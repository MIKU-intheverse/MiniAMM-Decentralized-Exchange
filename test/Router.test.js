const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, attach } = require("./helpers");

describe("Router (user-facing flows)", function () {
  let owner, alice;
  let factory, router, tokenA, tokenB, tokenC;
  const ONE_HOUR = 3600;

  async function deadline() {
    const block = await ethers.provider.getBlock("latest");
    return block.timestamp + ONE_HOUR;
  }

  beforeEach(async function () {
    [owner, alice] = await ethers.getSigners();

    factory = await deploy("Factory", [], owner);
    router = await deploy("Router", [await factory.getAddress()], owner);

    tokenA = await deploy("ERC20Mock", ["Token A", "TKA", ethers.parseEther("1000000")], owner);
    tokenB = await deploy("ERC20Mock", ["Token B", "TKB", ethers.parseEther("1000000")], owner);
    tokenC = await deploy("ERC20Mock", ["Token C", "TKC", ethers.parseEther("1000000")], owner);

    for (const token of [tokenA, tokenB, tokenC]) {
      await token.approve(await router.getAddress(), ethers.MaxUint256);
      await token.connect(alice).approve(await router.getAddress(), ethers.MaxUint256);
      await token.transfer(alice.address, ethers.parseEther("10000"));
    }
  });

  it("creates a pair automatically and adds balanced liquidity", async function () {
    const dl = await deadline();
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      dl
    );

    const pairAddress = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
    expect(pairAddress).to.not.equal(ethers.ZeroAddress);

    const pair = attach("Pair", pairAddress, owner);
    expect(await pair.balanceOf(owner.address)).to.be.gt(0);
  });

  it("computes the optimal second-token amount when reserves already exist", async function () {
    const dl = await deadline();
    // Seed the pool at a 1:2 ratio.
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("100"),
      ethers.parseEther("200"),
      0,
      0,
      owner.address,
      dl
    );

    // Alice offers too much tokenB relative to tokenA; router should only
    // pull the amount that matches the pool ratio and refund the rest
    // (by simply not transferring more than needed).
    const aliceTokenBBefore = await tokenB.balanceOf(alice.address);
    await router.connect(alice).addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("50"), // desired A
      ethers.parseEther("1000"), // desired B (way more than the 1:2 ratio needs)
      0,
      0,
      alice.address,
      dl
    );
    const aliceTokenBAfter = await tokenB.balanceOf(alice.address);

    // Router should have taken ~100 tokenB (50 * 2), not 1000.
    const tokenBSpent = aliceTokenBBefore - aliceTokenBAfter;
    expect(tokenBSpent).to.equal(ethers.parseEther("100"));
  });

  it("removes liquidity back to the underlying tokens", async function () {
    const dl = await deadline();
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("100"),
      ethers.parseEther("100"),
      0,
      0,
      owner.address,
      dl
    );

    const pairAddress = await factory.getPair(await tokenA.getAddress(), await tokenB.getAddress());
    const pair = attach("Pair", pairAddress, owner);
    const liquidity = await pair.balanceOf(owner.address);
    await pair.approve(await router.getAddress(), liquidity);

    const balBeforeA = await tokenA.balanceOf(owner.address);
    await router.removeLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      liquidity,
      0,
      0,
      owner.address,
      dl
    );
    const balAfterA = await tokenA.balanceOf(owner.address);
    expect(balAfterA).to.be.gt(balBeforeA);
    expect(await pair.balanceOf(owner.address)).to.equal(0);
  });

  it("swaps an exact amount of input token for output token", async function () {
    const dl = await deadline();
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      dl
    );

    const path = [await tokenA.getAddress(), await tokenB.getAddress()];
    const amountIn = ethers.parseEther("10");
    const [, expectedOut] = await router.getAmountsOut(amountIn, path);

    const balBefore = await tokenB.balanceOf(alice.address);
    await router.connect(alice).swapExactTokensForTokens(amountIn, expectedOut, path, alice.address, dl);
    const balAfter = await tokenB.balanceOf(alice.address);

    expect(balAfter - balBefore).to.equal(expectedOut);
  });

  it("reverts a swap when output would be below the slippage minimum", async function () {
    const dl = await deadline();
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      dl
    );

    const path = [await tokenA.getAddress(), await tokenB.getAddress()];
    const amountIn = ethers.parseEther("10");
    const [, expectedOut] = await router.getAmountsOut(amountIn, path);
    const unreasonableMin = expectedOut + ethers.parseEther("1"); // demand more than possible

    await expect(
      router.connect(alice).swapExactTokensForTokens(amountIn, unreasonableMin, path, alice.address, dl)
    ).to.be.revertedWith("MiniAMMRouter: INSUFFICIENT_OUTPUT_AMOUNT");
  });

  it("reverts a swap submitted after its deadline", async function () {
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      await deadline()
    );

    const path = [await tokenA.getAddress(), await tokenB.getAddress()];
    const expiredDeadline = (await ethers.provider.getBlock("latest")).timestamp - 1;

    await expect(
      router.connect(alice).swapExactTokensForTokens(
        ethers.parseEther("10"),
        0,
        path,
        alice.address,
        expiredDeadline
      )
    ).to.be.revertedWith("MiniAMMRouter: EXPIRED");
  });

  it("routes a multi-hop swap A -> B -> C through two pairs", async function () {
    const dl = await deadline();
    await router.addLiquidity(
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      dl
    );
    await router.addLiquidity(
      await tokenB.getAddress(),
      await tokenC.getAddress(),
      ethers.parseEther("1000"),
      ethers.parseEther("1000"),
      0,
      0,
      owner.address,
      dl
    );

    const path = [await tokenA.getAddress(), await tokenB.getAddress(), await tokenC.getAddress()];
    const amountIn = ethers.parseEther("10");
    const amounts = await router.getAmountsOut(amountIn, path);
    const expectedFinalOut = amounts[amounts.length - 1];

    const balBefore = await tokenC.balanceOf(alice.address);
    await router.connect(alice).swapExactTokensForTokens(amountIn, expectedFinalOut, path, alice.address, dl);
    const balAfter = await tokenC.balanceOf(alice.address);

    expect(balAfter - balBefore).to.equal(expectedFinalOut);
    // Multi-hop should cost more output than a hypothetical single 1000:1000
    // hop at the same input, since two 0.3% fees are paid along the way.
    expect(expectedFinalOut).to.be.lt(amountIn);
  });
});
