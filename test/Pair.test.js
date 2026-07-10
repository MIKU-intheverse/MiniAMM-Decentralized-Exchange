const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, attach } = require("./helpers");

describe("Pair (core AMM logic)", function () {
  let owner, alice, bob;
  let factory, tokenA, tokenB, pair, token0, token1;

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();

    factory = await deploy("Factory", [], owner);
    tokenA = await deploy("ERC20Mock", ["Token A", "TKA", ethers.parseEther("1000000")], owner);
    tokenB = await deploy("ERC20Mock", ["Token B", "TKB", ethers.parseEther("1000000")], owner);

    await factory.createPair(await tokenA.getAddress(), await tokenB.getAddress());
    const pairAddress = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
    pair = attach("Pair", pairAddress, owner);

    const token0Address = await pair.token0();
    token0 = (await tokenA.getAddress()) === token0Address ? tokenA : tokenB;
    token1 = token0 === tokenA ? tokenB : tokenA;
  });

  async function addInitialLiquidity(amount0, amount1) {
    await token0.transfer(await pair.getAddress(), amount0);
    await token1.transfer(await pair.getAddress(), amount1);
    await pair.mint(owner.address);
  }

  it("mints MINIMUM_LIQUIDITY permanently to the dead address on first deposit", async function () {
    const amount0 = ethers.parseEther("100");
    const amount1 = ethers.parseEther("400"); // 1:4 ratio -> sqrt(100*400) = 200
    await addInitialLiquidity(amount0, amount1);

    const minLiquidity = await pair.MINIMUM_LIQUIDITY();
    const deadBalance = await pair.balanceOf("0x000000000000000000000000000000000000dEaD");
    expect(deadBalance).to.equal(minLiquidity);

    const expectedLiquidity = ethers.parseEther("200") - minLiquidity;
    expect(await pair.balanceOf(owner.address)).to.equal(expectedLiquidity);
  });

  it("mints proportional LP tokens for subsequent deposits", async function () {
    await addInitialLiquidity(ethers.parseEther("100"), ethers.parseEther("100"));
    const totalSupplyBefore = await pair.totalSupply();

    // Second deposit at the same ratio should get the same proportional share.
    await token0.transfer(await pair.getAddress(), ethers.parseEther("50"));
    await token1.transfer(await pair.getAddress(), ethers.parseEther("50"));
    await pair.mint(alice.address);

    const aliceLiquidity = await pair.balanceOf(alice.address);
    // Alice deposited half of what was already there -> should get ~half the existing supply.
    expect(aliceLiquidity).to.equal(totalSupplyBefore / 2n);
  });

  it("swaps respect the constant-product invariant net of the 0.3% fee", async function () {
    await addInitialLiquidity(ethers.parseEther("1000"), ethers.parseEther("1000"));

    const amountIn = ethers.parseEther("10");
    const [reserve0Before, reserve1Before] = await pair.getReserves();

    // amountOut = (amountIn * 997 * reserveOut) / (reserveIn * 1000 + amountIn * 997)
    const amountInWithFee = amountIn * 997n;
    const numerator = amountInWithFee * reserve1Before;
    const denominator = reserve0Before * 1000n + amountInWithFee;
    const expectedOut = numerator / denominator;

    await token0.connect(owner).transfer(await pair.getAddress(), amountIn);
    await pair.swap(0, expectedOut, alice.address, "0x");

    expect(await token1.balanceOf(alice.address)).to.equal(expectedOut);

    const [reserve0After, reserve1After] = await pair.getReserves();
    // k should not decrease (it grows slightly because of the fee retained in the pool)
    expect(reserve0After * reserve1After).to.be.gte(reserve0Before * reserve1Before);
  });

  it("rejects a swap that would violate the constant-product invariant", async function () {
    await addInitialLiquidity(ethers.parseEther("1000"), ethers.parseEther("1000"));
    await token0.transfer(await pair.getAddress(), ethers.parseEther("10"));

    // Demanding way more output than the fee-adjusted invariant allows must revert.
    await expect(pair.swap(0, ethers.parseEther("50"), alice.address, "0x")).to.be.revertedWith("MiniAMM: K");
  });

  it("burns LP tokens for a proportional share of both tokens", async function () {
    await addInitialLiquidity(ethers.parseEther("100"), ethers.parseEther("100"));
    const liquidity = await pair.balanceOf(owner.address);

    await pair.transfer(await pair.getAddress(), liquidity);
    const balBefore0 = await token0.balanceOf(owner.address);
    const balBefore1 = await token1.balanceOf(owner.address);

    await pair.burn(owner.address);

    const balAfter0 = await token0.balanceOf(owner.address);
    const balAfter1 = await token1.balanceOf(owner.address);
    expect(balAfter0).to.be.gt(balBefore0);
    expect(balAfter1).to.be.gt(balBefore1);

    // Only the permanently-locked MINIMUM_LIQUIDITY should remain.
    expect(await pair.totalSupply()).to.equal(await pair.MINIMUM_LIQUIDITY());
  });

  it("prevents a non-factory address from calling initialize", async function () {
    await expect(pair.connect(alice).initialize(await tokenA.getAddress(), await tokenB.getAddress())).to.be
      .revertedWith("MiniAMM: FORBIDDEN");
  });
});
