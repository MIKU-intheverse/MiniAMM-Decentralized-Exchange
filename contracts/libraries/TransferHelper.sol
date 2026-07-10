// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Wraps ERC20 transfer/transferFrom so that both spec-compliant
/// tokens (return bool) and non-compliant tokens (return nothing, e.g. USDT)
/// are handled the same way: success = call succeeded AND (no return data OR
/// return data decodes to true).
library TransferHelper {
    function safeTransfer(address token, address to, uint256 value) internal {
        (bool success, bytes memory data) =
            token.call(abi.encodeWithSignature("transfer(address,uint256)", to, value));
        require(success && (data.length == 0 || abi.decode(data, (bool))), "TransferHelper: TRANSFER_FAILED");
    }

    function safeTransferFrom(address token, address from, address to, uint256 value) internal {
        (bool success, bytes memory data) =
            token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", from, to, value));
        require(success && (data.length == 0 || abi.decode(data, (bool))), "TransferHelper: TRANSFER_FROM_FAILED");
    }
}
