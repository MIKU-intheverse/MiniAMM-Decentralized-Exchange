# MiniAMM

**A constant-product Automated Market Maker (AMM) built from scratch in Solidity.**

MiniAMM is a decentralized exchange implementation inspired by the core mechanics of Uniswap V2. I built this project to understand how decentralized exchanges work at the smart-contract level, from liquidity management and token swaps to pricing mathematics and atomic transaction execution.

Rather than building another basic token-swapping contract, I implemented the core components of an AMM protocol: a Factory for pool deployment, Pair contracts for liquidity and swaps, and a Router for user-facing operations.

The implementation supports LP tokens, a 0.3% swap fee, multi-hop routing, slippage protection, and flash swaps.

## Architecture

I structured the protocol around three main contracts, with a separate library handling the mathematical operations used during swaps.

```mermaid
flowchart TB
    User["User / Liquidity Provider"]

    subgraph Protocol["MiniAMM Protocol"]
        Router["Router"]
        Factory["Factory"]
        Library["MiniAMMLibrary"]

        subgraph Pool["Liquidity Pool"]
            Pair["Pair Contract"]
            LP["LP Token (ERC20)"]
            Reserves["Token Reserves"]
        end

        Callback["Flash Swap Callback"]
    end

    subgraph Tokens["ERC20 Tokens"]
        TokenA["Token A"]
        TokenB["Token B"]
    end

    User --> Router
    Router --> Factory
    Router --> Library
    Factory --> Pair
    Router --> Pair

    Pair --> LP
    Pair --> Reserves

    Pair <--> TokenA
    Pair <--> TokenB

    Pair --> Callback
    Callback --> Pair
```

### Factory

I implemented the Factory to handle liquidity pool deployment and discovery.

- Deploys one Pair contract for each token combination.
- Uses `CREATE2` for deterministic deployment.
- Maintains a registry of deployed pairs.
- Exposes `getPair` and `allPairs` for pool discovery.

Keeping deployment and registry management in a separate contract avoids coupling pool creation with swap execution.

### Pair

The Pair contract contains the core AMM logic. Each instance represents a liquidity pool between two ERC20 tokens.

I implemented the Pair contract to handle:

- Token reserve management.
- LP token minting and burning.
- Token swaps.
- Constant-product invariant enforcement.
- The 0.3% swap fee.
- Flash swaps through callback execution.

The Pair also implements ERC20 functionality for LP shares, allowing liquidity providers to hold and transfer their ownership of the pool.

### Router

The Router is the user-facing entry point for liquidity and swap operations.

I kept the Router responsible for coordinating operations rather than duplicating the pool's core accounting logic.

It handles:

- Adding and removing liquidity.
- Calculating balanced liquidity deposits.
- Executing direct swaps.
- Routing swaps across multiple pools.
- Enforcing minimum output and maximum input constraints.
- Checking transaction deadlines.

The Router uses `MiniAMMLibrary` for pricing calculations and interacts with Pair contracts to execute operations.

### MiniAMMLibrary

I separated the mathematical operations used by the Router into a standalone library.

It provides:

- `getAmountOut`
- `getAmountIn`
- `getAmountsOut`
- `getAmountsIn`

This separation keeps pricing calculations independent from transaction execution and makes the math easier to test in isolation.

---

## Core AMM Mechanics

### Constant-Product Invariant

The protocol follows the constant-product market-making model:

\[
x \times y = k
\]

Where:

- \(x\) represents the reserve of token A.
- \(y\) represents the reserve of token B.
- \(k\) represents the constant-product invariant.

When a swap takes place, the reserve ratio changes and determines the execution price.

I enforce the invariant inside the Pair contract so that the product of the adjusted reserves cannot decrease after a swap.

### Swap Pricing

Every swap applies a 0.3% fee.

The output amount is calculated using:

```solidity
amountInWithFee = amountIn * 997;

amountOut =
    (amountInWithFee * reserveOut) /
    (reserveIn * 1000 + amountInWithFee);
```

The fee remains in the liquidity pool and contributes to the value held by liquidity providers.

### Invariant Enforcement

Rather than relying only on the Router's calculated output, I verify the adjusted token balances directly inside `Pair.swap()`.

```solidity
balance0Adjusted = balance0 * 1000 - amount0In * 3;
balance1Adjusted = balance1 * 1000 - amount1In * 3;

require(
    balance0Adjusted * balance1Adjusted >=
    reserve0 * reserve1 * 1000**2
);
```

This check enforces the constant-product invariant while accounting for the swap fee.

All calculations use Solidity integer arithmetic, avoiding floating-point precision issues.

---

## Liquidity Management

Liquidity providers deposit both tokens into a pool and receive LP tokens representing their proportional ownership.

### Initial Liquidity

For the first liquidity deposit, I calculate the initial LP share using the geometric mean of the deposited amounts:

\[
L = \sqrt{amount_0 \times amount_1}
\]

The protocol permanently locks the first `MINIMUM_LIQUIDITY` shares (1000) at a dead address.

The liquidity minted to the initial depositor is:

\[
L_{user} = \sqrt{amount_0 \times amount_1} - 1000
\]

This provides first-depositor protection against a known manipulation involving extremely small initial deposits followed by direct token donations to the pool.

### Adding and Removing Liquidity

For subsequent deposits, the Router calculates the appropriate token amounts using the existing pool reserves.

When liquidity is removed, the Pair burns the corresponding LP tokens and transfers the provider's proportional share of the underlying reserves.

### LP Token Accounting

I implemented LP tokens directly within the Pair contract as ERC20 tokens.

They represent proportional ownership of the liquidity pool and allow liquidity providers to manage their positions independently of the underlying assets.

---

## Swap Execution

MiniAMM supports direct swaps as well as multi-hop routing across multiple liquidity pools.

### Direct Swaps

A direct swap exchanges one token for another through a single Pair contract.

The Router calculates the expected output using the pool reserves and the 0.3% fee before executing the swap.

### Multi-Hop Swaps

I implemented multi-hop routing so users can exchange tokens through intermediate liquidity pools.

For example:

```text
Token A → Token B → Token C
```

Each hop uses the output of the previous pool as its input.

The pricing library calculates the amounts across the complete path before execution. Since every hop applies its own 0.3% fee, the total cost accounts for cumulative trading fees.

### Slippage Protection

The Router enforces transaction-level protections:

| Parameter | Purpose |
|---|---|
| `amountOutMin` | Minimum acceptable output amount |
| `amountInMax` | Maximum acceptable input amount |
| `deadline` | Latest timestamp at which a transaction can execute |

These checks protect users from unfavourable execution caused by reserve changes or delayed transactions.

---

## Flash Swaps

I implemented flash swaps to support borrowing tokens from a liquidity pool and using them within the same transaction.

The borrower must return the borrowed tokens along with the applicable fee before the transaction completes.

The execution flow is:

```text
User
  |
  v
Pair.swap()
  |
  v
Tokens transferred to borrower
  |
  v
FlashSwap callback
  |
  v
Borrower uses the tokens
  |
  v
Tokens + fee returned
  |
  v
Invariant verification
  |
  v
Transaction completes
```

The Pair contract verifies the final balances after the callback.

If the borrower does not return the required amount, the invariant check fails and the entire transaction reverts.

I also implemented a `FlashSwapBorrower` contract to demonstrate and test this behaviour.

---

## Testing and Validation

I focused testing on both individual contract behaviour and interactions between protocol components.

The project uses Hardhat with JavaScript-based tests.

### Pair Tests

These tests cover the core liquidity pool functionality:

- Liquidity minting and burning.
- Reserve updates.
- Swap execution.
- Fee accounting.
- Constant-product invariant enforcement.

### Router Tests

I test the Router's liquidity and swap operations, including:

- Adding and removing liquidity.
- Direct swaps.
- Multi-hop swaps.
- Slippage protection.
- Transaction deadline enforcement.

### Flash Swap Tests

The flash swap tests verify both successful and unsuccessful execution.

They check that:

- Borrowing and repaying with the applicable fee succeeds.
- Pool reserves reflect the completed transaction.
- An unpaid flash swap reverts the entire transaction.

### Randomized Invariant Testing

One important part of the test suite is `test/Invariant.random.test.js`.

I implemented a seeded pseudo-random test that executes 200 swaps in both directions and checks the constant-product invariant after every swap.

The test verifies that \(k\) never decreases after an individual swap.

Using a seeded random generator makes the test repeatable while still exercising different input amounts and swap directions.

### Mathematical Validation

I test the Router's pricing library independently and against multi-hop swap paths.

The tests also verify that multiple hops incur cumulative fees compared with a direct swap.

---

## Performance and Gas Reporting

I included gas reporting in the test workflow to observe the execution costs of important smart-contract operations.

This provides visibility into the gas required for:

- Pool deployment.
- Liquidity provision.
- Liquidity removal.
- Token swaps.
- Flash swaps.

---

## Technology Stack

| Technology | Purpose |
|---|---|
| Solidity | Smart contract development |
| Hardhat | Development environment and testing |
| JavaScript | Test implementation and deployment scripts |
| solc | Solidity compilation |
| ethers.js | Contract interaction |
| Node.js | Project runtime |
| npm | Dependency management |

---

## Project Structure

```text
MiniAMM/
│
├── contracts/
│   ├── Factory.sol
│   ├── Pair.sol
│   ├── Router.sol
│   │
│   ├── interfaces/
│   │   ├── IMiniAMMFactory.sol
│   │   ├── IMiniAMMPair.sol
│   │   └── IMiniAMMCallee.sol
│   │
│   ├── libraries/
│   │   ├── Math.sol
│   │   ├── TransferHelper.sol
│   │   └── MiniAMMLibrary.sol
│   │
│   └── test/
│       ├── ERC20Mock.sol
│       └── FlashSwapBorrower.sol
│
├── test/
│   ├── Pair.test.js
│   ├── Router.test.js
│   ├── FlashSwap.test.js
│   ├── Invariant.random.test.js
│   └── helpers.js
│
├── scripts/
│   ├── compile.js
│   └── deploy.js
│
└── README.md
```

---

## Running the Project

### Prerequisites

- Node.js
- npm

The project runs against Hardhat's local in-memory network, so no external RPC connection or Foundry installation is required for local development and testing.

### Installation

Clone the repository and install dependencies:

```bash
git clone <repository-url>

cd MiniAMM

npm install
```

### Compile Contracts

```bash
npm run compile
```

I use a manually invoked Solidity compiler through `scripts/compile.js`. It generates contract artifacts in `artifacts-manual/`.

The compiler is installed through npm, avoiding dependence on Hardhat's compiler auto-downloader.

### Run Tests

```bash
npm test
```

This runs the contract test suite and generates a gas report.

### Local Deployment

```bash
npm run deploy:local
```

This deploys the Factory and Router to the local Hardhat network.

---

## Engineering Decisions

**Separation of responsibilities**

I kept Factory, Pair, Router, and the mathematical library separate so that deployment, pool accounting, routing, and pricing calculations each have a clear responsibility.

**Integer-based pricing**

All AMM calculations use integer arithmetic. This avoids floating-point precision issues and keeps invariant enforcement consistent with Solidity's execution model.

**Deterministic pool deployment**

I used `CREATE2` for Pair deployment and maintained a central registry in the Factory for pool discovery.

**Invariant enforcement inside the Pair**

The Pair contract verifies adjusted token balances after swaps instead of relying only on calculations performed by the Router. This keeps the invariant check at the contract responsible for holding the reserves.

**Repeatable randomized testing**

I added seeded randomized invariant testing to exercise different swap amounts and directions while keeping test results reproducible.

**Independent implementation**

I used the publicly documented mechanics of Uniswap V2 as a design reference, but wrote the Solidity contracts in this repository independently.

---

**MiniAMM — Built from scratch to understand the mechanics behind decentralized exchanges, liquidity pools, and automated market making.**
