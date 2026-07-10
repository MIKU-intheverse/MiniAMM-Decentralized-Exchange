# MiniAMM — a constant-product AMM/DEX in Solidity

A from-scratch implementation of an automated market maker, built in the
same shape as Uniswap V2 (Factory / Pair / Router split, LP tokens, 0.3%
swap fee, flash swaps) but independently written and simplified in a few
places for clarity. Built as a portfolio project to go deep on DeFi
mechanics: the constant-product invariant, LP share accounting, multi-hop
routing, and flash-swap callbacks.

## What's implemented

- **Factory** — deploys one `Pair` per token combination via `CREATE2`,
  keeps a registry (`getPair`, `allPairs`).
- **Pair** — the actual liquidity pool. Holds reserves, mints/burns LP
  tokens (itself an ERC20), enforces `x * y = k` net of a 0.3% fee on every
  swap, supports **flash swaps** (borrow tokens, use them, repay + fee, all
  in one transaction — or the whole tx reverts).
- **Router** — the contract users actually call. Computes balanced
  liquidity deposits, walks multi-hop swap paths, and enforces slippage
  (`amountOutMin` / `amountInMax`) and deadlines.
- **MiniAMMLibrary** — the router-side math (`getAmountOut`, `getAmountIn`,
  multi-hop `getAmountsOut`/`getAmountsIn`), as a standalone library so it's
  easy to unit-test in isolation.

## Why this is more than a tutorial clone

- **First-depositor protection**: the first `MINIMUM_LIQUIDITY` (1000) LP
  shares are permanently locked to a dead address, closing a known
  griefing vector where an attacker mints a dust amount of liquidity then
  donates tokens directly to the pair to skew the price-per-share for the
  next depositor.
- **Flash swaps with a real repayment test**: `FlashSwapBorrower` borrows
  tokens, and the test suite proves (a) repayment with the fee works and
  reserves grow, and (b) an unpaid flash swap reverts the *entire*
  transaction, not just the repayment step.
- **A randomized invariant test** (`test/Invariant.random.test.js`): runs
  200 pseudo-random swaps in both directions with a seeded PRNG and
  asserts `k` never decreases after any single one — this is the same
  property a Foundry fuzz/invariant test would check, just implemented by
  hand in Hardhat/JS (see "Toolchain note" below for why).
- **Router math tested against multi-hop paths**, not just a single pair —
  including verifying that two hops cost more than one (two fees stacked).

## Toolchain note: Hardhat, not Foundry

This project uses **Hardhat + a manually-invoked `solc`** rather than
Foundry. Practically, `solc` is pulled in as an npm package
(`node scripts/compile.js`) instead of relying on Hardhat's built-in
compiler auto-downloader, so the whole project builds in network-restricted
environments (CI runners with an egress allowlist, sandboxes, etc.) without
needing to reach `binaries.soliditylang.org`. If you have unrestricted
network access, you can just as well run `npx hardhat compile` directly —
both produce equivalent output; `scripts/compile.js` is the one this
repo's `npm test` depends on.

## Project layout

```
contracts/
  Factory.sol             Pair registry + CREATE2 deployment
  Pair.sol                Core AMM: reserves, mint/burn, swap, flash swaps
  Router.sol              User-facing entrypoint: liquidity + multi-hop swaps
  interfaces/              IMiniAMMFactory, IMiniAMMPair, IMiniAMMCallee
  libraries/
    Math.sol               Integer sqrt (LP share math) + min()
    TransferHelper.sol      safeTransfer/safeTransferFrom for non-standard ERC20s
    MiniAMMLibrary.sol      Router-side quote/getAmountOut/getAmountsOut math
  test/
    ERC20Mock.sol           Mintable ERC20 for local testing
    FlashSwapBorrower.sol   Example flash-swap consumer (borrow -> use -> repay)
test/
  Pair.test.js             Core AMM unit tests
  Router.test.js           Liquidity + swap + slippage/deadline integration tests
  FlashSwap.test.js         Flash swap success + forced-revert cases
  Invariant.random.test.js  200-swap randomized invariant check
  helpers.js                Loads manually-compiled artifacts for ethers
scripts/
  compile.js                Manual solc compile (see Toolchain note above)
  deploy.js                 Deploys Factory + Router to any Hardhat network
```

## The core math

**Swap output** (constant product, 0.3% fee):
```
amountInWithFee = amountIn * 997
amountOut = (amountInWithFee * reserveOut) / (reserveIn * 1000 + amountInWithFee)
```

**Invariant check** (inside `Pair.swap`, done in integers, no floating point):
```
balance0Adjusted = balance0 * 1000 - amount0In * 3
balance1Adjusted = balance1 * 1000 - amount1In * 3
require(balance0Adjusted * balance1Adjusted >= reserve0 * reserve1 * 1000**2)
```
This is what actually enforces the fee: the post-trade product must be at
least the pre-trade product scaled by `1000²`, which only holds if ~0.3%
of the input was left behind in the pool.

**LP shares on first deposit:**
```
liquidity = sqrt(amount0 * amount1) - MINIMUM_LIQUIDITY
```
Geometric mean, so a lopsided first deposit doesn't let the depositor claim
more than their fair share; `MINIMUM_LIQUIDITY` is burned to a dead address
forever (see "first-depositor protection" above).

## Running it

Requires Node.js. No Foundry, no external RPC needed — everything runs
against Hardhat's in-memory network.

```bash
npm install
npm run compile   # compiles contracts/ into artifacts-manual/*.json
npm test          # runs the full test suite (16 tests) + a gas report
npm run deploy:local   # deploys Factory + Router to the local Hardhat network
```

## Known simplifications (and why)

These are deliberate scope decisions for a portfolio project, documented
rather than hidden:

- **No TWAP price oracle.** Real Uniswap V2 accumulates
  `price0CumulativeLast`/`price1CumulativeLast` every block for external
  price oracles. Omitted here to keep `Pair.sol` focused on the swap/mint/
  burn mechanics that are the point of this project; it's the natural next
  addition if you want to build an oracle-consuming contract on top.
- **Router looks up pairs via `factory.getPair()`** instead of predicting
  `CREATE2` addresses off-chain from a hardcoded init-code hash. The
  hardcoded-hash trick saves one external call per lookup but is a classic
  footgun — if `Pair`'s bytecode changes even slightly, the hash goes stale
  and the router silently resolves the wrong address. Correctness over a
  small gas saving.
- **No protocol fee switch** (`feeTo` in real Uniswap V2). All 0.3% goes to
  LPs; adding a protocol-fee cut is a small, well-contained extension.
- **`double`-free by construction** — Solidity has no floating point, so
  this is more "worth stating" than "a tradeoff": all math above is exact
  integer arithmetic, which is why the ordering of `* 1000` before `/` in
  the invariant check matters (division truncates).

## Possible extensions

- TWAP price oracle (`price0CumulativeLast`, `price1CumulativeLast`)
- Protocol fee switch (`feeTo`, mimicking Uniswap V2's `1/6`-of-fee split)
- Permit-style approvals (EIP-2612) on the LP token to skip a separate
  `approve` transaction before `removeLiquidity`
- A subgraph or simple indexer over `Sync`/`Swap`/`Mint`/`Burn` events for
  a frontend price chart
- Foundry-based fuzz/invariant tests if/when Foundry is available, as a
  complement to (not replacement for) the existing Hardhat suite

## Credits

The constant-product AMM design (`x*y=k`, LP tokens, 0.3% fee, flash
swaps) follows the publicly documented mechanics popularized by Uniswap
V2. All Solidity in this repository is an original implementation written
for this project, not copied from Uniswap's source.
