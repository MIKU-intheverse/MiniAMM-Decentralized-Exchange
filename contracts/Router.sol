// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./interfaces/IMiniAMMFactory.sol";
import "./interfaces/IMiniAMMPair.sol";
import "./libraries/MiniAMMLibrary.sol";
import "./libraries/TransferHelper.sol";

/// @title MiniAMM Router
/// @notice The contract users/wallets actually interact with. Handles:
///   - creating pairs on demand
///   - computing balanced liquidity deposits (so you don't have to do the
///     ratio math yourself and risk donating tokens to the pool)
///   - multi-hop swaps along a token path
///   - slippage protection (amountMin / amountOutMin) and deadlines
/// None of this logic touches token custody directly except via
/// transferFrom-into-pair, so a bug here can't lock funds already in a pool.
contract Router {
    using TransferHelper for address;

    address public immutable factory;

    modifier ensure(uint256 deadline) {
        require(block.timestamp <= deadline, "MiniAMMRouter: EXPIRED");
        _;
    }

    constructor(address _factory) {
        factory = _factory;
    }

    // ------------------------------------------------------------------
    // Liquidity
    // ------------------------------------------------------------------

    function _addLiquidity(
        address tokenA,
        address tokenB,
        uint256 amountADesired,
        uint256 amountBDesired,
        uint256 amountAMin,
        uint256 amountBMin
    ) internal returns (uint256 amountA, uint256 amountB) {
        if (IMiniAMMFactory(factory).getPair(tokenA, tokenB) == address(0)) {
            IMiniAMMFactory(factory).createPair(tokenA, tokenB);
        }
        (uint256 reserveA, uint256 reserveB) = MiniAMMLibrary.getReserves(factory, tokenA, tokenB);
        if (reserveA == 0 && reserveB == 0) {
            (amountA, amountB) = (amountADesired, amountBDesired);
        } else {
            uint256 amountBOptimal = MiniAMMLibrary.quote(amountADesired, reserveA, reserveB);
            if (amountBOptimal <= amountBDesired) {
                require(amountBOptimal >= amountBMin, "MiniAMMRouter: INSUFFICIENT_B_AMOUNT");
                (amountA, amountB) = (amountADesired, amountBOptimal);
            } else {
                uint256 amountAOptimal = MiniAMMLibrary.quote(amountBDesired, reserveB, reserveA);
                assert(amountAOptimal <= amountADesired);
                require(amountAOptimal >= amountAMin, "MiniAMMRouter: INSUFFICIENT_A_AMOUNT");
                (amountA, amountB) = (amountAOptimal, amountBDesired);
            }
        }
    }

    /// @notice Deposit tokenA + tokenB at (as close as possible to) the
    /// current pool ratio, minting LP tokens to `to`.
    function addLiquidity(
        address tokenA,
        address tokenB,
        uint256 amountADesired,
        uint256 amountBDesired,
        uint256 amountAMin,
        uint256 amountBMin,
        address to,
        uint256 deadline
    ) external ensure(deadline) returns (uint256 amountA, uint256 amountB, uint256 liquidity) {
        (amountA, amountB) = _addLiquidity(tokenA, tokenB, amountADesired, amountBDesired, amountAMin, amountBMin);
        address pair = MiniAMMLibrary.pairFor(factory, tokenA, tokenB);
        tokenA.safeTransferFrom(msg.sender, pair, amountA);
        tokenB.safeTransferFrom(msg.sender, pair, amountB);
        liquidity = IMiniAMMPair(pair).mint(to);
    }

    /// @notice Burn LP tokens for the underlying tokenA + tokenB.
    /// Caller must have approved the Router to move their LP tokens.
    function removeLiquidity(
        address tokenA,
        address tokenB,
        uint256 liquidity,
        uint256 amountAMin,
        uint256 amountBMin,
        address to,
        uint256 deadline
    ) external ensure(deadline) returns (uint256 amountA, uint256 amountB) {
        address pair = MiniAMMLibrary.pairFor(factory, tokenA, tokenB);
        pair.safeTransferFrom(msg.sender, pair, liquidity); // send LP tokens to the pair itself
        (uint256 amount0, uint256 amount1) = IMiniAMMPair(pair).burn(to);
        (address token0, ) = MiniAMMLibrary.sortTokens(tokenA, tokenB);
        (amountA, amountB) = tokenA == token0 ? (amount0, amount1) : (amount1, amount0);
        require(amountA >= amountAMin, "MiniAMMRouter: INSUFFICIENT_A_AMOUNT");
        require(amountB >= amountBMin, "MiniAMMRouter: INSUFFICIENT_B_AMOUNT");
    }

    // ------------------------------------------------------------------
    // Swaps
    // ------------------------------------------------------------------

    /// @dev Walks `path` calling swap() on each pair in turn. Intermediate
    /// hops send output directly to the NEXT pair (saving a token transfer);
    /// only the final hop sends to `_to`.
    function _swap(uint256[] memory amounts, address[] memory path, address _to) internal {
        for (uint256 i; i < path.length - 1; i++) {
            (address input, address output) = (path[i], path[i + 1]);
            (address token0, ) = MiniAMMLibrary.sortTokens(input, output);
            uint256 amountOut = amounts[i + 1];
            (uint256 amount0Out, uint256 amount1Out) =
                input == token0 ? (uint256(0), amountOut) : (amountOut, uint256(0));
            address to = i < path.length - 2 ? MiniAMMLibrary.pairFor(factory, output, path[i + 2]) : _to;
            IMiniAMMPair(MiniAMMLibrary.pairFor(factory, input, output)).swap(amount0Out, amount1Out, to, new bytes(0));
        }
    }

    /// @notice Swap an exact amount of input token for as much output token
    /// as possible along `path`, reverting if the final output is below
    /// `amountOutMin` (slippage protection).
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external ensure(deadline) returns (uint256[] memory amounts) {
        amounts = MiniAMMLibrary.getAmountsOut(factory, amountIn, path);
        require(amounts[amounts.length - 1] >= amountOutMin, "MiniAMMRouter: INSUFFICIENT_OUTPUT_AMOUNT");
        path[0].safeTransferFrom(msg.sender, MiniAMMLibrary.pairFor(factory, path[0], path[1]), amounts[0]);
        _swap(amounts, path, to);
    }

    /// @notice Swap as little input token as possible for an exact amount
    /// of output token along `path`, reverting if the required input
    /// exceeds `amountInMax` (slippage protection).
    function swapTokensForExactTokens(
        uint256 amountOut,
        uint256 amountInMax,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external ensure(deadline) returns (uint256[] memory amounts) {
        amounts = MiniAMMLibrary.getAmountsIn(factory, amountOut, path);
        require(amounts[0] <= amountInMax, "MiniAMMRouter: EXCESSIVE_INPUT_AMOUNT");
        path[0].safeTransferFrom(msg.sender, MiniAMMLibrary.pairFor(factory, path[0], path[1]), amounts[0]);
        _swap(amounts, path, to);
    }

    // ------------------------------------------------------------------
    // View helpers (so a frontend/tests can quote without simulating a tx)
    // ------------------------------------------------------------------

    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory) {
        return MiniAMMLibrary.getAmountsOut(factory, amountIn, path);
    }

    function getAmountsIn(uint256 amountOut, address[] calldata path) external view returns (uint256[] memory) {
        return MiniAMMLibrary.getAmountsIn(factory, amountOut, path);
    }
}
