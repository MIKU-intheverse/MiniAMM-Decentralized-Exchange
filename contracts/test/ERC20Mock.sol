// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Plain ERC20 for local testing only — mints the full supply to
/// whoever deploys it so tests can fund accounts freely.
contract ERC20Mock is ERC20 {
    constructor(string memory name_, string memory symbol_, uint256 initialSupply)
        ERC20(name_, symbol_)
    {
        _mint(msg.sender, initialSupply);
    }

    /// @dev Test-only faucet so individual test cases can top up any account.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
