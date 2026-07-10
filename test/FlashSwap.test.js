const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, attach } = require("./helpers");

describe("Flash swaps", function () {
  let owner, payer;
  let factory, tokenA, tokenB, pair, borrower;

  beforeEach(async function () {
    [owner, payer] = await ethers.getSigners();

    factory = await deploy("Factory", [], owner);
    tokenA = await deploy("ERC20Mock", ["Token A", "TKA", ethers.parseEther("1000000")], owner);
    tokenB = await deploy("ERC20Mock", ["Token B", "TKB", ethers.parseEther("1000000")], owner);

    await factory.createPair(await tokenA.getAddress(), await tokenB.getAddress());
    const pairAddress = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
    pair = attach("Pair", pairAddress, owner);

    await tokenA.transfer(pairAddress, ethers.parseEther("1000"));
    await tokenB.transfer(pairAddress, ethers.parseEther("1000"));
    await pair.mint(owner.address);

    borrower = await deploy("FlashSwapBorrower", [], owner);

    // Fund `payer` with enough tokens to cover the flash-swap fee top-up,
    // and let the borrower contract pull from them via transferFrom.
    await tokenA.transfer(payer.address, ethers.parseEther("100"));
    await tokenB.transfer(payer.address, ethers.parseEther("100"));
    await tokenA.connect(payer).approve(await borrower.getAddress(), ethers.MaxUint256);
    await tokenB.connect(payer).approve(await borrower.getAddress(), ethers.MaxUint256);
  });

  it("lets a borrower take tokens out and repay with the 0.3% fee in the same tx", async function () {
    const token0Address = await pair.token0();
    const borrowingToken0 = token0Address === (await tokenA.getAddress());

    const [reserve0Before, reserve1Before] = await pair.getReserves();
    const borrowAmount = ethers.parseEther("10");

    const amount0Out = borrowingToken0 ? borrowAmount : 0n;
    const amount1Out = borrowingToken0 ? 0n : borrowAmount;

    await borrower
      .connect(payer)
      .triggerFlashSwap(await pair.getAddress(), amount0Out, amount1Out);

    const [reserve0After, reserve1After] = await pair.getReserves();
    // Reserves should have grown slightly (the fee stays in the pool),
    // proving the borrowed amount was repaid with interest, not just repaid.
    expect(reserve0After * reserve1After).to.be.gt(reserve0Before * reserve1Before);
  });

  it("reverts the whole transaction if the flash swap isn't repaid", async function () {
    // Drain payer's approval first, so the transferFrom inside
    // miniAMMCall() reverts and the whole flash-swap transaction reverts
    // along with it (proving there's no way to walk away without paying).
    await tokenA.connect(payer).approve(await borrower.getAddress(), 0);
    await tokenB.connect(payer).approve(await borrower.getAddress(), 0);

    const token0Address = await pair.token0();
    const borrowingToken0 = token0Address === (await tokenA.getAddress());
    const borrowAmount = ethers.parseEther("10");
    const amount0Out = borrowingToken0 ? borrowAmount : 0n;
    const amount1Out = borrowingToken0 ? 0n : borrowAmount;

    await expect(
      borrower.connect(payer).triggerFlashSwap(await pair.getAddress(), amount0Out, amount1Out)
    ).to.be.reverted;
  });
});
