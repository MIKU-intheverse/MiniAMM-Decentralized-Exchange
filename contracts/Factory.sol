// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./interfaces/IMiniAMMFactory.sol";
import "./interfaces/IMiniAMMPair.sol";
import "./Pair.sol";

/// @title MiniAMM Factory
/// @notice Deploys one Pair per unique token combination and keeps a
/// registry so the Router (or anyone) can look pairs up. Uses CREATE2 so
/// pair addresses are deterministic given (token0, token1) — useful if you
/// ever want to predict a pair's address before it's created.
contract Factory is IMiniAMMFactory {
    mapping(address => mapping(address => address)) public override getPair;
    address[] public override allPairs;

    function allPairsLength() external view override returns (uint256) {
        return allPairs.length;
    }

    function createPair(address tokenA, address tokenB) external override returns (address pair) {
        require(tokenA != tokenB, "MiniAMM: IDENTICAL_ADDRESSES");
        (address token0, address token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        require(token0 != address(0), "MiniAMM: ZERO_ADDRESS");
        require(getPair[token0][token1] == address(0), "MiniAMM: PAIR_EXISTS");

        bytes32 salt = keccak256(abi.encodePacked(token0, token1));
        pair = address(new Pair{salt: salt}());
        IMiniAMMPair(pair).initialize(token0, token1);

        getPair[token0][token1] = pair;
        getPair[token1][token0] = pair; // populate reverse mapping too
        allPairs.push(pair);

        emit PairCreated(token0, token1, pair, allPairs.length);
    }
}
