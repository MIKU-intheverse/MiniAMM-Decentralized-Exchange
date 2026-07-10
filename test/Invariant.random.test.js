const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, attach } = require("./helpers");

// This project uses Hardhat rather than Foundry (Foundry's installer isn't
// reachable from this sandbox's network allowlist), so instead of
// Foundry's built-in fuzz/invariant testing, this test does the same job
// by hand: run many randomized swaps with a fixed seed and assert the
// core invariant (k never decreases) holds after every single one.
describe("Invariant: k never decreases across random swaps", function () {
  it("holds across 200 pseudo-random swaps in both directions", async function () {
    const [owner, trader] = await ethers.getSigners();

    const factory = await deploy("Factory", [], owner);
    const tokenA = await deploy("ERC20Mock", ["Token A", "TKA", ethers.parseEther("10000000")], owner);
    const tokenB = await deploy("ERC20Mock", ["Token B", "TKB", ethers.parseEther("10000000")], owner);

    await factory.createPair(await tokenA.getAddress(), await tokenB.getAddress());
    const pairAddress = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
    const pair = attach("Pair", pairAddress, owner);

    const token0Address = await pair.token0();
    const token0 = token0Address === (await tokenA.getAddress()) ? tokenA : tokenB;
    const token1 = token0 === tokenA ? tokenB : tokenA;

    await token0.transfer(pairAddress, ethers.parseEther("100000"));
    await token1.transfer(pairAddress, ethers.parseEther("100000"));
    await pair.mint(owner.address);

    await token0.transfer(trader.address, ethers.parseEther("50000"));
    await token1.transfer(trader.address, ethers.parseEther("50000"));

    // Simple deterministic PRNG (xorshift32) so failures are reproducible
    // without needing a real fuzzing engine.
    let state = 0x9e3779b9;
    function nextRandom() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 0xffffffff;
    }

    const NUM_SWAPS = 200;
    for (let i = 0; i < NUM_SWAPS; i++) {
      const [reserve0, reserve1] = await pair.getReserves();
      const kBefore = reserve0 * reserve1;

      const swapToken0In = nextRandom() < 0.5;
      // Keep trade sizes small relative to reserves so we never hit
      // "INSUFFICIENT_LIQUIDITY" from demanding more than the pool holds.
      const amountIn = ethers.parseEther((1 + Math.floor(nextRandom() * 50)).toString());

      if (swapToken0In) {
        const amountInWithFee = amountIn * 997n;
        const amountOut = (amountInWithFee * reserve1) / (reserve0 * 1000n + amountInWithFee);
        await token0.connect(trader).transfer(pairAddress, amountIn);
        await pair.connect(trader).swap(0, amountOut, trader.address, "0x");
      } else {
        const amountInWithFee = amountIn * 997n;
        const amountOut = (amountInWithFee * reserve0) / (reserve1 * 1000n + amountInWithFee);
        await token1.connect(trader).transfer(pairAddress, amountIn);
        await pair.connect(trader).swap(amountOut, 0, trader.address, "0x");
      }

      const [reserve0After, reserve1After] = await pair.getReserves();
      const kAfter = reserve0After * reserve1After;

      expect(kAfter, `k decreased on swap #${i}`).to.be.gte(kBefore);
    }
  });
});
