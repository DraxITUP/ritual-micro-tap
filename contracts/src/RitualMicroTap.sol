// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Ritual Micro Tap
/// @notice A simple native RITUAL faucet game for Ritual Chain testnet.
contract RitualMicroTap {
    address public owner;
    bool public paused;
    uint256 public totalPlays;
    uint256 public totalPaid;

    uint256 public constant COOLDOWN = 12 hours;
    uint256 public constant TINY_WIN = 0.002 ether;
    uint256 public constant SMALL_WIN = 0.006 ether;
    uint256 public constant STARTER_GAS = 0.0005 ether;
    uint256 public constant STARTER_GAS_COOLDOWN = 48 hours;

    mapping(address => uint256) public lastPlayedAt;
    mapping(address => uint256) public lastStarterGasClaimedAt;

    event Tapped(address indexed player, uint256 reward, uint256 roll, uint256 nextPlayAt);
    event StarterGasClaimed(address indexed user, uint256 amount, uint256 nextClaimAt);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Paused(bool paused);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    error NotOwner();
    error TapPaused();
    error CooldownActive(uint256 nextPlayAt);
    error StarterGasCooldownActive(uint256 nextClaimAt);
    error ZeroAddress();
    error InsufficientTreasury();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice Play once per cooldown for a chance at a tiny or small native RITUAL win.
    function tap() external {
        if (paused) revert TapPaused();

        uint256 lastPlay = lastPlayedAt[msg.sender];
        uint256 availableAt = lastPlay + COOLDOWN;
        if (lastPlay != 0 && block.timestamp < availableAt) revert CooldownActive(availableAt);

        uint256 roll = uint256(
            keccak256(
                abi.encodePacked(
                    block.prevrandao,
                    block.timestamp,
                    msg.sender,
                    totalPlays,
                    address(this).balance
                )
            )
        ) % 100;

        uint256 reward;
        if (roll < 60) {
            reward = TINY_WIN;
        } else if (roll < 85) {
            reward = SMALL_WIN;
        }

        if (reward > address(this).balance) {
            reward = 0;
        }

        uint256 nextPlayTimestamp = block.timestamp + COOLDOWN;

        lastPlayedAt[msg.sender] = block.timestamp;
        totalPlays += 1;
        totalPaid += reward;

        if (reward > 0) {
            (bool success, ) = payable(msg.sender).call{value: reward}("");
            if (!success) revert TransferFailed();
        }

        emit Tapped(msg.sender, reward, roll, nextPlayTimestamp);
    }

    /// @notice Claims a small native RITUAL drip for starter gas once per cooldown.
    function claimStarterGas() external {
        if (paused) revert TapPaused();
        if (address(this).balance < STARTER_GAS) revert InsufficientTreasury();

        uint256 lastClaim = lastStarterGasClaimedAt[msg.sender];
        uint256 availableAt = lastClaim + STARTER_GAS_COOLDOWN;
        if (lastClaim != 0 && block.timestamp < availableAt) {
            revert StarterGasCooldownActive(availableAt);
        }

        uint256 nextClaimTimestamp = block.timestamp + STARTER_GAS_COOLDOWN;

        lastStarterGasClaimedAt[msg.sender] = block.timestamp;

        (bool success, ) = payable(msg.sender).call{value: STARTER_GAS}("");
        if (!success) revert TransferFailed();

        emit StarterGasClaimed(msg.sender, STARTER_GAS, nextClaimTimestamp);
    }

    /// @notice Returns true when a player can tap immediately.
    function canPlay(address player) external view returns (bool) {
        uint256 lastPlay = lastPlayedAt[player];
        return lastPlay == 0 || block.timestamp >= lastPlay + COOLDOWN;
    }

    /// @notice Returns the timestamp when a player can next tap, or 0 if they have never played.
    function nextPlayAt(address player) external view returns (uint256) {
        uint256 lastPlay = lastPlayedAt[player];
        if (lastPlay == 0) return 0;
        return lastPlay + COOLDOWN;
    }

    /// @notice Returns true when a player can claim starter gas immediately.
    function canClaimStarterGas(address user) external view returns (bool) {
        uint256 lastClaim = lastStarterGasClaimedAt[user];
        return lastClaim == 0 || block.timestamp >= lastClaim + STARTER_GAS_COOLDOWN;
    }

    /// @notice Returns the timestamp when a player can next claim starter gas, or 0 if never claimed.
    function nextStarterGasClaimAt(address user) external view returns (uint256) {
        uint256 lastClaim = lastStarterGasClaimedAt[user];
        if (lastClaim == 0) return 0;
        return lastClaim + STARTER_GAS_COOLDOWN;
    }

    /// @notice Returns this contract's native RITUAL treasury balance.
    function treasuryBalance() external view returns (uint256) {
        return address(this).balance;
    }

    /// @notice Withdraws native RITUAL from the treasury.
    function withdraw(uint256 amount, address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount > address(this).balance) revert InsufficientTreasury();

        (bool success, ) = to.call{value: amount}("");
        if (!success) revert TransferFailed();

        emit Withdrawn(to, amount);
    }

    /// @notice Pauses or unpauses tapping.
    function setPaused(bool newPaused) external onlyOwner {
        paused = newPaused;
        emit Paused(newPaused);
    }

    /// @notice Transfers contract ownership.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();

        address oldOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(oldOwner, newOwner);
    }
}
