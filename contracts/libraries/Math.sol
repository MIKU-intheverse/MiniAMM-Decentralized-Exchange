// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

library Math {
    /// @dev Integer square root via the Babylonian method. Used to derive the
    /// initial LP token supply as sqrt(amount0 * amount1), so first-depositor
    /// LP share is proportional to the geometric mean of the two deposits
    /// rather than favoring either token.
    function sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
        // z remains 0 for y == 0
    }

    function min(uint256 x, uint256 y) internal pure returns (uint256) {
        return x < y ? x : y;
    }
}
