// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Implement this to receive a flash swap callback from Pair.swap().
/// The pair sends you the requested output tokens BEFORE you've paid for
/// them; your callback must ensure the pair ends up whole (via repayment
/// tokens or by returning the borrowed tokens), or the outer swap() call
/// reverts when it re-checks the constant-product invariant.
interface IMiniAMMCallee {
    function miniAMMCall(
        address sender,
        uint256 amount0Out,
        uint256 amount1Out,
        bytes calldata data
    ) external;
}
