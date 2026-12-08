// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {x402BatchSettlement} from "../../src/x402BatchSettlement.sol";
import {ERC3009DepositCollector} from "../../src/periphery/ERC3009DepositCollector.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function name() external view returns (string memory);
    function version() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @notice End-to-end checks of the Shanghai build against the real tUSD8 contract on a fork of
///         QDay Aevum testnet (chain 44005). Run with:
///         forge test --match-path test/aevum/AevumFork.t.sol --fork-url https://rpc-test.qday.info -vv
/// @dev    Skips itself when not running on an Aevum fork.
contract AevumForkTest is Test {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant AEVUM_CHAIN_ID = 44005;

    bytes32 constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    ITUSD8 token = ITUSD8(TUSD8);
    x402BatchSettlement settlement;
    ERC3009DepositCollector collector;

    uint256 payerPk = 0xA11CE;
    uint256 agentPk = 0xA6E47; // payerAuthorizer: the agent's voucher-signing key
    uint256 receiverAuthPk = 0xB0B;
    address payer;
    address agent;
    address receiverAuthorizer;
    address receiver = makeAddr("api-provider");
    address facilitator = makeAddr("facilitator"); // any relayer; pays gas

    uint128 constant DEPOSIT = 10_000_000; // 10 tUSD8
    uint128 constant PRICE = 1_000; // 0.001 tUSD8 per request

    modifier onlyAevumFork() {
        if (block.chainid != AEVUM_CHAIN_ID || TUSD8.code.length == 0) {
            vm.skip(true);
        }
        _;
    }

    function setUp() public {
        payer = vm.addr(payerPk);
        agent = vm.addr(agentPk);
        receiverAuthorizer = vm.addr(receiverAuthPk);
        if (block.chainid != AEVUM_CHAIN_ID) return;
        settlement = new x402BatchSettlement();
        collector = new ERC3009DepositCollector(address(settlement));
        deal(TUSD8, payer, 100_000_000); // 100 tUSD8 on the fork only
    }

    // ---------------------------------------------------------------- helpers

    function _config(bytes32 salt) internal view returns (x402BatchSettlement.ChannelConfig memory c) {
        c = x402BatchSettlement.ChannelConfig({
            payer: payer,
            payerAuthorizer: agent,
            receiver: receiver,
            receiverAuthorizer: receiverAuthorizer,
            token: TUSD8,
            withdrawDelay: 2 hours,
            salt: salt
        });
    }

    function _collectorData(bytes32 channelId, uint128 amount, uint256 salt) internal view returns (bytes memory) {
        uint256 validAfter = 0;
        uint256 validBefore = block.timestamp + 1 hours;
        bytes32 nonce = keccak256(abi.encode(channelId, salt));
        bytes32 structHash = keccak256(
            abi.encode(
                RECEIVE_WITH_AUTHORIZATION_TYPEHASH, payer, address(collector), uint256(amount), validAfter, validBefore, nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerPk, digest);
        return abi.encode(validAfter, validBefore, salt, abi.encodePacked(r, s, v));
    }

    function _deposit(x402BatchSettlement.ChannelConfig memory c, uint128 amount, uint256 salt) internal returns (uint256 gasUsed) {
        bytes32 id = settlement.getChannelId(c);
        bytes memory data = _collectorData(id, amount, salt);
        vm.prank(facilitator);
        uint256 g = gasleft();
        settlement.deposit(c, amount, address(collector), data);
        gasUsed = g - gasleft();
    }

    function _voucher(x402BatchSettlement.ChannelConfig memory c, uint128 ceiling, uint256 pk)
        internal
        view
        returns (x402BatchSettlement.VoucherClaim memory vc)
    {
        bytes32 digest = settlement.getVoucherDigest(settlement.getChannelId(c), ceiling);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        vc.voucher = x402BatchSettlement.Voucher({channel: c, maxClaimableAmount: ceiling});
        vc.signature = abi.encodePacked(r, s, v);
        vc.totalClaimed = ceiling;
    }

    function _claimWithSig(x402BatchSettlement.VoucherClaim[] memory claims) internal returns (uint256 gasUsed) {
        bytes32 digest = settlement.getClaimBatchDigest(claims);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(receiverAuthPk, digest);
        vm.prank(facilitator);
        uint256 g = gasleft();
        settlement.claimWithSignature(claims, abi.encodePacked(r, s, v));
        gasUsed = g - gasleft();
    }

    function _one(x402BatchSettlement.VoucherClaim memory vc)
        internal
        pure
        returns (x402BatchSettlement.VoucherClaim[] memory a)
    {
        a = new x402BatchSettlement.VoucherClaim[](1);
        a[0] = vc;
    }

    // ------------------------------------------------------------------ tests

    function test_fork_tusd8Metadata() public onlyAevumFork {
        assertEq(token.decimals(), 6);
        assertEq(token.name(), "tUSD8");
        assertEq(token.version(), "2");
    }

    /// Full lifecycle: gasless ERC-3009 deposit, N cumulative vouchers off-chain, one claim, one settle,
    /// cooperative refund of the unused escrow.
    function test_fork_lifecycle() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(1)));
        bytes32 id = settlement.getChannelId(c);

        uint256 gDeposit = _deposit(c, DEPOSIT, 1);
        (uint128 bal, uint128 claimed) = settlement.channels(id);
        assertEq(bal, DEPOSIT);
        assertEq(claimed, 0);
        assertEq(token.balanceOf(address(settlement)), DEPOSIT);

        // 500 paid requests: the agent signs 500 cumulative vouchers off-chain. Only the last one matters.
        x402BatchSettlement.VoucherClaim memory last;
        for (uint256 i = 1; i <= 500; ++i) {
            last = _voucher(c, uint128(i) * PRICE, agentPk);
        }

        uint256 gClaim = _claimWithSig(_one(last));
        (, claimed) = settlement.channels(id);
        assertEq(claimed, 500 * PRICE);

        uint256 receiverBefore = token.balanceOf(receiver);
        vm.prank(facilitator);
        uint256 g = gasleft();
        settlement.settle(receiver, TUSD8);
        uint256 gSettle = g - gasleft();
        assertEq(token.balanceOf(receiver) - receiverBefore, 500 * PRICE);

        // Cooperative refund of the rest, by the receiver side.
        uint256 payerBefore = token.balanceOf(payer);
        vm.prank(receiverAuthorizer);
        settlement.refund(c, DEPOSIT - 500 * PRICE);
        assertEq(token.balanceOf(payer) - payerBefore, DEPOSIT - 500 * PRICE);
        assertEq(token.balanceOf(address(settlement)), 0);

        emit log_named_uint("gas deposit (ERC-3009, first)", gDeposit);
        emit log_named_uint("gas claimWithSignature (1 channel)", gClaim);
        emit log_named_uint("gas settle", gSettle);
    }

    function test_fork_claimAboveCeilingReverts() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(2)));
        _deposit(c, DEPOSIT, 2);
        x402BatchSettlement.VoucherClaim memory vc = _voucher(c, 10 * PRICE, agentPk);
        vc.totalClaimed = 11 * PRICE; // receiver tries to take more than the agent signed
        x402BatchSettlement.VoucherClaim[] memory a = _one(vc);
        bytes32 digest = settlement.getClaimBatchDigest(a);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(receiverAuthPk, digest);
        vm.prank(facilitator);
        vm.expectRevert(x402BatchSettlement.ClaimExceedsCeiling.selector);
        settlement.claimWithSignature(a, abi.encodePacked(r, s, v));
    }

    function test_fork_voucherSignedByWrongKeyReverts() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(3)));
        _deposit(c, DEPOSIT, 3);
        // When payerAuthorizer is set, even the payer's own key cannot sign vouchers.
        x402BatchSettlement.VoucherClaim memory vc = _voucher(c, 10 * PRICE, payerPk);
        x402BatchSettlement.VoucherClaim[] memory a = _one(vc);
        bytes32 digest = settlement.getClaimBatchDigest(a);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(receiverAuthPk, digest);
        vm.prank(facilitator);
        vm.expectRevert(x402BatchSettlement.InvalidSignature.selector);
        settlement.claimWithSignature(a, abi.encodePacked(r, s, v));
    }

    function test_fork_replayedOldVoucherIsNoop() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(4)));
        bytes32 id = settlement.getChannelId(c);
        _deposit(c, DEPOSIT, 4);
        _claimWithSig(_one(_voucher(c, 20 * PRICE, agentPk)));
        _claimWithSig(_one(_voucher(c, 10 * PRICE, agentPk))); // older, lower ceiling
        (, uint128 claimed) = settlement.channels(id);
        assertEq(claimed, 20 * PRICE);
    }

    /// Timed withdrawal started by the agent key: funds can only go to the payer, and the receiver can
    /// still claim outstanding vouchers during the delay.
    function test_fork_timedWithdrawalByAgentKey() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(5)));
        bytes32 id = settlement.getChannelId(c);
        _deposit(c, DEPOSIT, 5);
        x402BatchSettlement.VoucherClaim memory vc = _voucher(c, 300 * PRICE, agentPk);

        vm.prank(agent);
        settlement.initiateWithdraw(c, DEPOSIT); // whole balance requested

        vm.warp(block.timestamp + 1 hours);
        _claimWithSig(_one(vc)); // server claims within the delay

        vm.warp(block.timestamp + 1 hours + 1);
        uint256 payerBefore = token.balanceOf(payer);
        uint256 agentBefore = token.balanceOf(agent);
        vm.prank(agent);
        settlement.finalizeWithdraw(c);
        assertEq(token.balanceOf(payer) - payerBefore, DEPOSIT - 300 * PRICE); // capped to unclaimed
        assertEq(token.balanceOf(agent), agentBefore); // never to the agent
        (uint128 bal, uint128 claimed) = settlement.channels(id);
        assertEq(bal, 300 * PRICE);
        assertEq(claimed, 300 * PRICE);
    }

    function test_fork_finalizeBeforeDelayReverts() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(6)));
        _deposit(c, DEPOSIT, 6);
        vm.prank(payer);
        settlement.initiateWithdraw(c, DEPOSIT);
        vm.warp(block.timestamp + 2 hours - 1);
        vm.prank(payer);
        vm.expectRevert(x402BatchSettlement.WithdrawDelayNotElapsed.selector);
        settlement.finalizeWithdraw(c);
    }

    /// Documents a known upstream property (acknowledged in the May 2026 audit): vouchers carry no epoch,
    /// so after a withdrawal and a re-deposit into the *same* channel config, an older voucher with a
    /// higher ceiling is still claimable against the new funds. Clients must open a fresh channel
    /// (new salt) instead of re-depositing into a drained one.
    function test_fork_oldVoucherClaimableAfterRedeposit_sameConfig() public onlyAevumFork {
        x402BatchSettlement.ChannelConfig memory c = _config(bytes32(uint256(7)));
        bytes32 id = settlement.getChannelId(c);
        _deposit(c, 1_000_000, 70);
        x402BatchSettlement.VoucherClaim memory high = _voucher(c, 900_000, agentPk); // signed, not yet claimed
        _claimWithSig(_one(_voucher(c, 100_000, agentPk)));

        vm.prank(payer);
        settlement.initiateWithdraw(c, 900_000);
        vm.warp(block.timestamp + 2 hours + 1);
        vm.prank(payer);
        settlement.finalizeWithdraw(c);

        _deposit(c, 5_000_000, 71); // re-deposit into the same channel
        _claimWithSig(_one(high)); // the old, higher voucher still works
        (, uint128 claimed) = settlement.channels(id);
        assertEq(claimed, 900_000);
    }
}
