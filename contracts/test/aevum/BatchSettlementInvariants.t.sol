// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

import {x402BatchSettlement} from "../../src/x402BatchSettlement.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockDepositCollector} from "../mocks/MockBatchDepositCollectors.sol";

/// @notice Drives x402BatchSettlement through random sequences of deposits, claims (including replays of
///         old vouchers), settles, timed withdrawals, refunds and time jumps, across several channels that
///         share receivers. Upstream ships unit tests for this contract but no invariant suite; this one runs
///         against the Shanghai build used on Aevum.
contract BatchSettlementHandler is Test {
    x402BatchSettlement public immutable settlement;
    MockERC20 public immutable token;
    MockDepositCollector public immutable collector;

    uint256 constant N_CHANNELS = 4;
    uint40 constant DELAY = 15 minutes;

    uint256[2] payerPk = [uint256(0x1001), 0x1002];
    uint256[2] agentPk = [uint256(0x2001), 0x2002];
    address[2] public receivers;
    uint256[2] raPk = [uint256(0x3001), 0x3002];

    x402BatchSettlement.ChannelConfig[N_CHANNELS] internal configs;

    // ghosts
    uint128[N_CHANNELS] public lastTotalClaimed;
    uint128[N_CHANNELS] public highestCeilingSigned;
    bytes[N_CHANNELS] internal highestVoucherSig;
    uint256 public totalMinted;
    uint256 public calls;

    constructor(x402BatchSettlement _s, MockERC20 _t, MockDepositCollector _c) {
        settlement = _s;
        token = _t;
        collector = _c;
        receivers[0] = makeAddr("receiver0");
        receivers[1] = makeAddr("receiver1");
        for (uint256 p = 0; p < 2; ++p) {
            address payer = vm.addr(payerPk[p]);
            token.mint(payer, 1_000_000e6);
            totalMinted += 1_000_000e6;
            vm.prank(payer);
            token.approve(address(collector), type(uint256).max);
        }
        // channel i: payer i%2, receiver (i/2)%2 -> both receivers aggregate two channels each
        for (uint256 i = 0; i < N_CHANNELS; ++i) {
            uint256 p = i % 2;
            uint256 r = (i / 2) % 2;
            configs[i] = x402BatchSettlement.ChannelConfig({
                payer: vm.addr(payerPk[p]),
                payerAuthorizer: vm.addr(agentPk[p]),
                receiver: receivers[r],
                receiverAuthorizer: vm.addr(raPk[r]),
                token: address(token),
                withdrawDelay: DELAY,
                salt: bytes32(i)
            });
        }
    }

    function config(uint256 i) external view returns (x402BatchSettlement.ChannelConfig memory) {
        return configs[i];
    }

    function _id(uint256 i) internal view returns (bytes32) {
        return settlement.getChannelId(configs[i]);
    }

    function _state(uint256 i) internal view returns (uint128 bal, uint128 claimed) {
        (bal, claimed) = settlement.channels(_id(i));
    }

    function _signVoucher(uint256 i, uint128 ceiling) internal view returns (bytes memory) {
        bytes32 digest = settlement.getVoucherDigest(_id(i), ceiling);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk[i % 2], digest);
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------- actions

    function deposit(uint256 i, uint128 amount) external {
        i = bound(i, 0, N_CHANNELS - 1);
        amount = uint128(bound(amount, 1, 50_000e6));
        if (token.balanceOf(configs[i].payer) < amount) return;
        settlement.deposit(configs[i], amount, address(collector), "");
        ++calls;
    }

    /// Agent signs a new cumulative voucher (possibly above the balance) and the receiver claims some amount
    /// up to min(ceiling, balance).
    function signAndClaim(uint256 i, uint128 extraCeiling, uint128 claimTo) external {
        i = bound(i, 0, N_CHANNELS - 1);
        (uint128 bal, uint128 claimed) = _state(i);
        uint128 ceiling = uint128(bound(extraCeiling, 0, 100_000e6)) + claimed;
        bytes memory sig = _signVoucher(i, ceiling);
        if (ceiling > highestCeilingSigned[i]) {
            highestCeilingSigned[i] = ceiling;
            highestVoucherSig[i] = sig;
        }
        uint128 upper = ceiling < bal ? ceiling : bal;
        if (upper <= claimed) return;
        uint128 target = uint128(bound(claimTo, claimed + 1, upper));
        x402BatchSettlement.VoucherClaim[] memory a = new x402BatchSettlement.VoucherClaim[](1);
        a[0] = x402BatchSettlement.VoucherClaim({
            voucher: x402BatchSettlement.Voucher({channel: configs[i], maxClaimableAmount: ceiling}),
            signature: sig,
            totalClaimed: target
        });
        vm.prank(configs[i].receiverAuthorizer);
        settlement.claim(a);
        ++calls;
    }

    /// Receiver replays the highest voucher ever signed for the channel (e.g. after a withdraw/re-deposit).
    function replayHighestVoucher(uint256 i, uint128 claimTo) external {
        i = bound(i, 0, N_CHANNELS - 1);
        uint128 ceiling = highestCeilingSigned[i];
        if (ceiling == 0) return;
        (uint128 bal, uint128 claimed) = _state(i);
        uint128 upper = ceiling < bal ? ceiling : bal;
        if (upper <= claimed) return;
        uint128 target = uint128(bound(claimTo, claimed + 1, upper));
        x402BatchSettlement.VoucherClaim[] memory a = new x402BatchSettlement.VoucherClaim[](1);
        a[0] = x402BatchSettlement.VoucherClaim({
            voucher: x402BatchSettlement.Voucher({channel: configs[i], maxClaimableAmount: ceiling}),
            signature: highestVoucherSig[i],
            totalClaimed: target
        });
        vm.prank(configs[i].receiver);
        settlement.claim(a);
        ++calls;
    }

    function settle(uint256 r) external {
        settlement.settle(receivers[bound(r, 0, 1)], address(token));
        ++calls;
    }

    function initiateWithdraw(uint256 i, uint128 amount, bool byAgent) external {
        i = bound(i, 0, N_CHANNELS - 1);
        (uint128 bal, uint128 claimed) = _state(i);
        (, uint40 initiatedAt) = settlement.pendingWithdrawals(_id(i));
        if (initiatedAt != 0 || bal == claimed) return;
        amount = uint128(bound(amount, 1, bal - claimed));
        vm.prank(byAgent ? configs[i].payerAuthorizer : configs[i].payer);
        settlement.initiateWithdraw(configs[i], amount);
        ++calls;
    }

    function finalizeWithdraw(uint256 i, bool byAgent) external {
        i = bound(i, 0, N_CHANNELS - 1);
        (, uint40 initiatedAt) = settlement.pendingWithdrawals(_id(i));
        if (initiatedAt == 0) return;
        if (block.timestamp < uint256(initiatedAt) + DELAY) vm.warp(uint256(initiatedAt) + DELAY);
        vm.prank(byAgent ? configs[i].payerAuthorizer : configs[i].payer);
        settlement.finalizeWithdraw(configs[i]);
        ++calls;
    }

    function refund(uint256 i, uint128 amount) external {
        i = bound(i, 0, N_CHANNELS - 1);
        amount = uint128(bound(amount, 1, 100_000e6));
        vm.prank(configs[i].receiverAuthorizer);
        settlement.refund(configs[i], amount);
        ++calls;
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 2 hours));
    }

    /// Records the current totalClaimed per channel; checked for monotonicity by the invariant.
    function snapshotClaims() external returns (bool monotone) {
        monotone = true;
        for (uint256 i = 0; i < N_CHANNELS; ++i) {
            (, uint128 claimed) = _state(i);
            if (claimed < lastTotalClaimed[i]) monotone = false;
            lastTotalClaimed[i] = claimed;
        }
    }
}

contract BatchSettlementInvariantsTest is StdInvariant, Test {
    x402BatchSettlement settlement;
    MockERC20 token;
    BatchSettlementHandler handler;

    function setUp() public {
        vm.warp(1_000_000);
        settlement = new x402BatchSettlement();
        token = new MockERC20("tUSD8 mock", "tUSD8", 6);
        MockDepositCollector collector = new MockDepositCollector();
        handler = new BatchSettlementHandler(settlement, token, collector);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.signAndClaim.selector;
        selectors[2] = handler.replayHighestVoucher.selector;
        selectors[3] = handler.settle.selector;
        selectors[4] = handler.initiateWithdraw.selector;
        selectors[5] = handler.finalizeWithdraw.selector;
        selectors[6] = handler.refund.selector;
        selectors[7] = handler.warp.selector;
        selectors[8] = handler.snapshotClaims.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function _sum() internal view returns (uint256 unclaimed, uint256[2] memory claimedPerReceiver) {
        for (uint256 i = 0; i < 4; ++i) {
            x402BatchSettlement.ChannelConfig memory c = handler.config(i);
            (uint128 bal, uint128 claimed) = settlement.channels(settlement.getChannelId(c));
            unclaimed += bal - claimed;
            claimedPerReceiver[c.receiver == handler.receivers(0) ? 0 : 1] += claimed;
        }
    }

    /// I1: a channel can never have claimed more than it holds.
    function invariant_claimedNeverExceedsBalance() public view {
        for (uint256 i = 0; i < 4; ++i) {
            (uint128 bal, uint128 claimed) = settlement.channels(settlement.getChannelId(handler.config(i)));
            assertLe(claimed, bal);
        }
    }

    /// I2: totalClaimed never decreases, including across withdrawals, refunds and re-deposits.
    function invariant_totalClaimedMonotone() public {
        assertTrue(handler.snapshotClaims());
    }

    /// I4 + I5: receiver aggregates equal the sum of their channels; settled never exceeds claimed.
    function invariant_receiverAggregates() public view {
        (, uint256[2] memory claimedPer) = _sum();
        for (uint256 r = 0; r < 2; ++r) {
            (uint128 rClaimed, uint128 rSettled) = settlement.receivers(handler.receivers(r), address(token));
            assertEq(rClaimed, claimedPer[r]);
            assertLe(rSettled, rClaimed);
            // Settled funds actually reached the receiver (receivers only ever get tokens via settle).
            assertEq(token.balanceOf(handler.receivers(r)), rSettled);
        }
    }

    /// I6: solvency. The contract holds exactly the unclaimed escrow plus claimed-but-unsettled funds.
    function invariant_solvency() public view {
        (uint256 unclaimed,) = _sum();
        uint256 unsettled;
        for (uint256 r = 0; r < 2; ++r) {
            (uint128 rClaimed, uint128 rSettled) = settlement.receivers(handler.receivers(r), address(token));
            unsettled += rClaimed - rSettled;
        }
        assertEq(token.balanceOf(address(settlement)), unclaimed + unsettled);
    }

    /// Conservation: no tokens are created or lost across payers, receivers and the contract.
    function invariant_conservation() public view {
        uint256 total = token.balanceOf(address(settlement)) + token.balanceOf(handler.receivers(0))
            + token.balanceOf(handler.receivers(1));
        for (uint256 i = 0; i < 2; ++i) {
            total += token.balanceOf(handler.config(i).payer);
        }
        assertEq(total, handler.totalMinted());
    }
}
