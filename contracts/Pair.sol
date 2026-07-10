// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./interfaces/IMiniAMMPair.sol";
import "./interfaces/IMiniAMMCallee.sol";
import "./libraries/Math.sol";
import "./libraries/TransferHelper.sol";

/// @title MiniAMM Pair
/// @notice A single constant-product (x * y = k) liquidity pool for two
/// ERC20 tokens. LP shares are themselves an ERC20 token minted/burned here.
/// This mirrors the classic Uniswap V2 core design: reserves + invariant
/// check live in the Pair, while user-facing convenience logic (safe
/// balanced deposits, multi-hop swaps, slippage/deadline checks) lives in
/// the Router. Keeping the Pair minimal is deliberate: less surface area
/// here means less that can go wrong in the contract that actually holds
/// the funds.
contract Pair is ERC20, IMiniAMMPair {
    using TransferHelper for address;

    uint256 public constant override MINIMUM_LIQUIDITY = 10 ** 3;

    address public immutable override factory;
    address public override token0;
    address public override token1;

    uint112 private reserve0;
    uint112 private reserve1;

    // Simple reentrancy guard. Cheaper than OZ's ReentrancyGuard for this
    // single-purpose contract and easy to audit at a glance.
    uint256 private unlocked = 1;
    modifier lock() {
        require(unlocked == 1, "MiniAMM: LOCKED");
        unlocked = 0;
        _;
        unlocked = 1;
    }

    constructor() ERC20("MiniAMM LP Token", "MAMM-LP") {
        factory = msg.sender;
    }

    /// @dev Called once by the Factory immediately after deployment.
    function initialize(address _token0, address _token1) external override {
        require(msg.sender == factory, "MiniAMM: FORBIDDEN");
        token0 = _token0;
        token1 = _token1;
    }

    function getReserves() public view override returns (uint112 _reserve0, uint112 _reserve1) {
        _reserve0 = reserve0;
        _reserve1 = reserve1;
    }

    function _update(uint256 balance0, uint256 balance1) private {
        require(balance0 <= type(uint112).max && balance1 <= type(uint112).max, "MiniAMM: OVERFLOW");
        reserve0 = uint112(balance0);
        reserve1 = uint112(balance1);
        emit Sync(reserve0, reserve1);
    }

    /// @notice Mints LP tokens for tokens already transferred into this
    /// contract. The Router transfers tokens in, THEN calls mint() — this
    /// two-step "transfer then call" pattern is what lets flash swaps and
    /// direct pool interactions work without the Pair needing to trust an
    /// external allowance check.
    function mint(address to) external override lock returns (uint256 liquidity) {
        (uint112 _reserve0, uint112 _reserve1) = getReserves();
        uint256 balance0 = IERC20(token0).balanceOf(address(this));
        uint256 balance1 = IERC20(token1).balanceOf(address(this));
        uint256 amount0 = balance0 - _reserve0;
        uint256 amount1 = balance1 - _reserve1;

        uint256 _totalSupply = totalSupply();
        if (_totalSupply == 0) {
            liquidity = Math.sqrt(amount0 * amount1) - MINIMUM_LIQUIDITY;
            // Permanently lock the first MINIMUM_LIQUIDITY shares. This
            // guards against a known first-depositor griefing vector where
            // an attacker mints a tiny amount of liquidity then donates
            // tokens directly to the pair to manipulate the price per share
            // for the next depositor.
            _mint(address(0xdEaD), MINIMUM_LIQUIDITY);
        } else {
            liquidity = Math.min((amount0 * _totalSupply) / _reserve0, (amount1 * _totalSupply) / _reserve1);
        }
        require(liquidity > 0, "MiniAMM: INSUFFICIENT_LIQUIDITY_MINTED");
        _mint(to, liquidity);

        _update(balance0, balance1);
        emit Mint(msg.sender, amount0, amount1);
    }

    /// @notice Burns LP tokens already transferred to this contract and
    /// returns the underlying tokens pro-rata.
    function burn(address to) external override lock returns (uint256 amount0, uint256 amount1) {
        address _token0 = token0;
        address _token1 = token1;
        uint256 balance0 = IERC20(_token0).balanceOf(address(this));
        uint256 balance1 = IERC20(_token1).balanceOf(address(this));
        uint256 liquidity = balanceOf(address(this));

        uint256 _totalSupply = totalSupply();
        amount0 = (liquidity * balance0) / _totalSupply;
        amount1 = (liquidity * balance1) / _totalSupply;
        require(amount0 > 0 && amount1 > 0, "MiniAMM: INSUFFICIENT_LIQUIDITY_BURNED");

        _burn(address(this), liquidity);
        _token0.safeTransfer(to, amount0);
        _token1.safeTransfer(to, amount1);

        balance0 = IERC20(_token0).balanceOf(address(this));
        balance1 = IERC20(_token1).balanceOf(address(this));
        _update(balance0, balance1);
        emit Burn(msg.sender, amount0, amount1, to);
    }

    /// @notice Core swap function. Supports flash swaps: if `data.length > 0`,
    /// the requested output tokens are sent to `to` BEFORE payment is
    /// checked, and `to.miniAMMCall(...)` is invoked so it can use the
    /// tokens (e.g. for arbitrage) and pay back within the same transaction.
    /// The invariant check at the end reverts the whole transaction if the
    /// pool wasn't made whole (with fee), so there's no way to walk away
    /// with an under-collateralized flash swap.
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data)
        external
        override
        lock
    {
        require(amount0Out > 0 || amount1Out > 0, "MiniAMM: INSUFFICIENT_OUTPUT_AMOUNT");
        (uint112 _reserve0, uint112 _reserve1) = getReserves();
        require(amount0Out < _reserve0 && amount1Out < _reserve1, "MiniAMM: INSUFFICIENT_LIQUIDITY");

        address _token0 = token0;
        address _token1 = token1;
        require(to != _token0 && to != _token1, "MiniAMM: INVALID_TO");

        if (amount0Out > 0) _token0.safeTransfer(to, amount0Out);
        if (amount1Out > 0) _token1.safeTransfer(to, amount1Out);
        if (data.length > 0) {
            IMiniAMMCallee(to).miniAMMCall(msg.sender, amount0Out, amount1Out, data);
        }

        uint256 balance0 = IERC20(_token0).balanceOf(address(this));
        uint256 balance1 = IERC20(_token1).balanceOf(address(this));

        uint256 amount0In = balance0 > _reserve0 - amount0Out ? balance0 - (_reserve0 - amount0Out) : 0;
        uint256 amount1In = balance1 > _reserve1 - amount1Out ? balance1 - (_reserve1 - amount1Out) : 0;
        require(amount0In > 0 || amount1In > 0, "MiniAMM: INSUFFICIENT_INPUT_AMOUNT");

        // Constant-product check net of the 0.3% fee, scaled by 1000 to
        // stay in integer arithmetic: (balance*1000 - amountIn*3) is
        // "balance after fee-adjusted deduction" for each side.
        uint256 balance0Adjusted = balance0 * 1000 - amount0In * 3;
        uint256 balance1Adjusted = balance1 * 1000 - amount1In * 3;
        require(
            balance0Adjusted * balance1Adjusted >= uint256(_reserve0) * uint256(_reserve1) * 1000 ** 2,
            "MiniAMM: K"
        );

        _update(balance0, balance1);
        emit Swap(msg.sender, amount0In, amount1In, amount0Out, amount1Out, to);
    }

    /// @notice Forces reserves to match actual balances. Lets anyone
    /// "skim" off tokens sent directly to the pair by mistake, without
    /// needing a full swap.
    function skim(address to) external lock {
        address _token0 = token0;
        address _token1 = token1;
        _token0.safeTransfer(to, IERC20(_token0).balanceOf(address(this)) - reserve0);
        _token1.safeTransfer(to, IERC20(_token1).balanceOf(address(this)) - reserve1);
    }

    /// @notice Forces reserves to match actual balances (recovers from a
    /// desynced state, e.g. after a rebasing token surprise).
    function sync() external lock {
        _update(IERC20(token0).balanceOf(address(this)), IERC20(token1).balanceOf(address(this)));
    }
}
