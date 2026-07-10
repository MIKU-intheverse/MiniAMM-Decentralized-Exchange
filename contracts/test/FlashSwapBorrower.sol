// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../interfaces/IMiniAMMCallee.sol";
import "../interfaces/IMiniAMMPair.sol";

/// @notice Minimal example of a flash-swap consumer, used in tests to prove
/// the borrow -> use -> repay-with-fee flow works end to end. A real
/// arbitrage bot would do something profitable with the borrowed tokens
/// inside miniAMMCall(); here we just repay from a pre-funded balance to
/// keep the test deterministic and focused on the mechanism, not a
/// simulated market.
contract FlashSwapBorrower is IMiniAMMCallee {
    function triggerFlashSwap(address pair, uint256 amount0Out, uint256 amount1Out) external {
        // Non-empty data is what tells Pair.swap() this is a flash swap and
        // it should call back into miniAMMCall() before checking the invariant.
        IMiniAMMPair(pair).swap(amount0Out, amount1Out, address(this), abi.encode(msg.sender));
    }

    function miniAMMCall(address /* sender */, uint256 amount0Out, uint256 amount1Out, bytes calldata data)
        external
        override
    {
        address pair = msg.sender;
        address token0 = IMiniAMMPair(pair).token0();
        address token1 = IMiniAMMPair(pair).token1();
        address payer = abi.decode(data, (address));

        // Repay with the standard 0.3% fee, rounding in the pool's favor,
        // pulling the fee top-up from `payer` (who must have pre-approved
        // this contract). This mirrors how a real flash-swap arbitrage
        // contract repays after using the borrowed tokens.
        if (amount0Out > 0) {
            uint256 amountToRepay = (amount0Out * 1000) / 997 + 1;
            IERC20(token0).transferFrom(payer, pair, amountToRepay);
        }
        if (amount1Out > 0) {
            uint256 amountToRepay = (amount1Out * 1000) / 997 + 1;
            IERC20(token1).transferFrom(payer, pair, amountToRepay);
        }
    }
}
