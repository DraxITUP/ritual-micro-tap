// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/RitualMicroTap.sol";

contract RitualMicroTapTest is Test {
    RitualMicroTap tap;

    address owner = makeAddr("owner");
    address player = makeAddr("player");
    address other = makeAddr("other");
    address payable recipient = payable(makeAddr("recipient"));

    event Tapped(address indexed player, uint256 reward, uint256 roll, uint256 nextPlayAt);
    event StarterGasClaimed(address indexed user, uint256 amount, uint256 nextClaimAt);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Paused(bool paused);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    function setUp() public {
        vm.prank(owner);
        tap = new RitualMicroTap();

        vm.deal(owner, 10 ether);
        vm.deal(player, 10 ether);
        vm.deal(other, 10 ether);
    }

    function test_ConstructorOwner() public {
        assertEq(tap.owner(), owner);
        assertEq(tap.COOLDOWN(), 12 hours);
        assertEq(tap.STARTER_GAS(), 0.0005 ether);
        assertEq(tap.STARTER_GAS_COOLDOWN(), 48 hours);
    }

    function test_ReceiveFundingAndFundedEvent() public {
        vm.expectEmit(true, false, false, true);
        emit Funded(owner, 1 ether);

        vm.prank(owner);
        (bool success, ) = address(tap).call{value: 1 ether}("");

        assertTrue(success);
        assertEq(address(tap).balance, 1 ether);
    }

    function test_TapSucceedsOnFirstPlay() public {
        _fund(1 ether);

        vm.prank(player);
        tap.tap();

        assertEq(tap.totalPlays(), 1);
        assertEq(tap.lastPlayedAt(player), block.timestamp);
    }

    function test_CooldownBlocksSecondPlay() public {
        _fund(1 ether);

        vm.prank(player);
        tap.tap();

        uint256 next = block.timestamp + tap.COOLDOWN();
        vm.expectRevert(abi.encodeWithSelector(RitualMicroTap.CooldownActive.selector, next));

        vm.prank(player);
        tap.tap();
    }

    function test_CanPlayAndNextPlayAtBehavior() public {
        assertTrue(tap.canPlay(player));
        assertEq(tap.nextPlayAt(player), 0);

        _fund(1 ether);

        vm.prank(player);
        tap.tap();

        uint256 next = block.timestamp + tap.COOLDOWN();
        assertFalse(tap.canPlay(player));
        assertEq(tap.nextPlayAt(player), next);

        vm.warp(next);
        assertTrue(tap.canPlay(player));
    }

    function test_ClaimStarterGasSucceedsOnFirstClaim() public {
        _fund(1 ether);

        uint256 beforeBalance = player.balance;

        vm.expectEmit(true, false, false, true);
        emit StarterGasClaimed(player, tap.STARTER_GAS(), block.timestamp + tap.STARTER_GAS_COOLDOWN());

        vm.prank(player);
        tap.claimStarterGas();

        assertEq(player.balance, beforeBalance + tap.STARTER_GAS());
        assertEq(tap.lastStarterGasClaimedAt(player), block.timestamp);
        assertEq(address(tap).balance, 1 ether - tap.STARTER_GAS());
    }

    function test_StarterGasCooldownBlocksSecondClaim() public {
        _fund(1 ether);

        vm.prank(player);
        tap.claimStarterGas();

        uint256 next = block.timestamp + tap.STARTER_GAS_COOLDOWN();
        vm.expectRevert(abi.encodeWithSelector(RitualMicroTap.StarterGasCooldownActive.selector, next));

        vm.prank(player);
        tap.claimStarterGas();
    }

    function test_CanClaimStarterGasAndNextClaimAtBehavior() public {
        assertTrue(tap.canClaimStarterGas(player));
        assertEq(tap.nextStarterGasClaimAt(player), 0);

        _fund(1 ether);

        vm.prank(player);
        tap.claimStarterGas();

        uint256 next = block.timestamp + tap.STARTER_GAS_COOLDOWN();
        assertFalse(tap.canClaimStarterGas(player));
        assertEq(tap.nextStarterGasClaimAt(player), next);

        vm.warp(next);
        assertTrue(tap.canClaimStarterGas(player));
    }

    function test_PausedBlocksStarterGasClaim() public {
        _fund(1 ether);

        vm.prank(owner);
        tap.setPaused(true);

        vm.expectRevert(RitualMicroTap.TapPaused.selector);
        vm.prank(player);
        tap.claimStarterGas();
    }

    function test_StarterGasClaimRevertsWhenTreasuryTooLow() public {
        _fund(tap.STARTER_GAS() - 1);

        vm.expectRevert(RitualMicroTap.InsufficientTreasury.selector);
        vm.prank(player);
        tap.claimStarterGas();
    }

    function test_PausedBlocksTap() public {
        vm.prank(owner);
        tap.setPaused(true);

        vm.expectRevert(RitualMicroTap.TapPaused.selector);
        vm.prank(player);
        tap.tap();
    }

    function test_OwnerOnlyWithdraw() public {
        _fund(1 ether);

        vm.expectRevert(RitualMicroTap.NotOwner.selector);
        vm.prank(other);
        tap.withdraw(0.1 ether, recipient);

        uint256 beforeBalance = recipient.balance;

        vm.expectEmit(true, false, false, true);
        emit Withdrawn(recipient, 0.1 ether);

        vm.prank(owner);
        tap.withdraw(0.1 ether, recipient);

        assertEq(recipient.balance, beforeBalance + 0.1 ether);
        assertEq(address(tap).balance, 0.9 ether);
    }

    function test_OwnerOnlySetPaused() public {
        vm.expectRevert(RitualMicroTap.NotOwner.selector);
        vm.prank(other);
        tap.setPaused(true);

        vm.expectEmit(false, false, false, true);
        emit Paused(true);

        vm.prank(owner);
        tap.setPaused(true);

        assertTrue(tap.paused());
    }

    function test_TransferOwnershipRejectsZeroAddress() public {
        vm.expectRevert(RitualMicroTap.ZeroAddress.selector);
        vm.prank(owner);
        tap.transferOwnership(address(0));
    }

    function test_TransferOwnershipOnlyOwnerAndUpdatesOwner() public {
        vm.expectRevert(RitualMicroTap.NotOwner.selector);
        vm.prank(other);
        tap.transferOwnership(other);

        vm.expectEmit(true, true, false, true);
        emit OwnershipTransferred(owner, other);

        vm.prank(owner);
        tap.transferOwnership(other);

        assertEq(tap.owner(), other);
    }

    function test_TotalPlaysIncrements() public {
        _fund(1 ether);

        vm.prank(player);
        tap.tap();

        vm.warp(block.timestamp + tap.COOLDOWN());

        vm.prank(player);
        tap.tap();

        assertEq(tap.totalPlays(), 2);
    }

    function test_TotalPaidOnlyIncreasesByActuallyPaidReward() public {
        _fund(1 ether);

        uint256 expectedPaid;

        vm.recordLogs();
        vm.prank(player);
        tap.tap();
        expectedPaid += _rewardFromLastTappedEvent();

        vm.warp(block.timestamp + tap.COOLDOWN());

        vm.recordLogs();
        vm.prank(player);
        tap.tap();
        expectedPaid += _rewardFromLastTappedEvent();

        assertEq(tap.totalPaid(), expectedPaid);
    }

    function test_TreasuryShortfallDoesNotRevertAndEmitsRewardZero() public {
        _fund(1 wei);

        vm.expectEmit(true, false, false, false);
        emit Tapped(player, 0, 0, 0);

        vm.prank(player);
        tap.tap();

        assertEq(tap.totalPlays(), 1);
        assertEq(tap.totalPaid(), 0);
        assertEq(address(tap).balance, 1 wei);
    }

    function _fund(uint256 amount) internal {
        vm.prank(owner);
        (bool success, ) = address(tap).call{value: amount}("");
        assertTrue(success);
    }

    function _rewardFromLastTappedEvent() internal returns (uint256 reward) {
        Vm.Log[] memory entries = vm.getRecordedLogs();
        bytes32 tappedTopic = keccak256("Tapped(address,uint256,uint256,uint256)");

        for (uint256 i = entries.length; i > 0; i--) {
            Vm.Log memory entry = entries[i - 1];
            if (entry.topics.length > 0 && entry.topics[0] == tappedTopic) {
                (reward, , ) = abi.decode(entry.data, (uint256, uint256, uint256));
                return reward;
            }
        }

        fail("Tapped event not found");
    }
}
