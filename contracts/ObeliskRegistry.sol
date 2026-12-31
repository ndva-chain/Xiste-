// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IAgentMemoryState} from "./IAgentMemoryState.sol";

/// @title  Obelisk registry
/// @notice Agent Memory State Registry following the ERC-8350 draft. It stores one head per memory
///         space and accepts only the next authorized transition. It never sees the memory itself.
/// @dev    No owner, no upgrade path, no fees. Anyone may submit a signed registration or transition.
contract ObeliskRegistry is IAgentMemoryState {
    bytes32 public constant MEMORY_SPACE_TYPEHASH = keccak256("MemorySpace(address initialController,bytes32 salt)");
    bytes32 public constant EXPERIENCE_DELTA_TYPEHASH = keccak256(
        "ExperienceDelta(bytes32 spaceId,uint64 sequence,bytes32 prevStateRoot,bytes32 deltaCommitment,bytes32 provenanceCommitment,bytes32 profileId,bytes32 locatorCommitment)"
    );
    bytes32 public constant MEMORY_STATE_TYPEHASH = keccak256("MemoryState(bytes32 prevStateRoot,bytes32 transitionId)");
    bytes32 public constant SPACE_REGISTRATION_TYPEHASH =
        keccak256("SpaceRegistration(bytes32 spaceId,address controller,address authorizer)");
    bytes32 public constant SPACE_AUTHORIZATION_TYPEHASH =
        keccak256("SpaceAuthorization(bytes32 spaceId,address newController,address newAuthorizer,uint64 nonce)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    struct Space {
        address controller;
        uint64 configNonce;
        address authorizer;
        uint64 sequence;
        bytes32 stateRoot;
        bytes32 transitionId;
    }

    mapping(bytes32 spaceId => Space) private spaces;

    error AlreadyRegistered();
    error BadSignature();
    error BadSpaceId();
    error EmptyCommitment();
    error UnknownSpace();
    error WrongRoot(bytes32 expected);
    error WrongSequence(uint64 expected);
    error ZeroAddress();

    function deriveSpaceId(address initialController, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(MEMORY_SPACE_TYPEHASH, initialController, salt));
    }

    function registerSpace(
        bytes32 spaceId,
        address controller,
        address authorizer,
        bytes32 salt,
        bytes calldata controllerSignature
    ) external {
        if (controller == address(0) || authorizer == address(0)) revert ZeroAddress();
        if (spaceId != deriveSpaceId(controller, salt)) revert BadSpaceId();
        Space storage s = spaces[spaceId];
        if (s.controller != address(0)) revert AlreadyRegistered();
        _authorize(
            controller,
            keccak256(abi.encode(SPACE_REGISTRATION_TYPEHASH, spaceId, controller, authorizer)),
            controllerSignature
        );
        s.controller = controller;
        s.authorizer = authorizer;
        emit SpaceRegistered(spaceId, controller, authorizer);
    }

    function updateSpaceAuthorization(
        bytes32 spaceId,
        address newController,
        address newAuthorizer,
        bytes calldata controllerSignature
    ) external {
        Space storage s = _known(spaceId);
        if (newController == address(0) || newAuthorizer == address(0)) revert ZeroAddress();
        uint64 nonce = s.configNonce + 1;
        _authorize(
            s.controller,
            keccak256(abi.encode(SPACE_AUTHORIZATION_TYPEHASH, spaceId, newController, newAuthorizer, nonce)),
            controllerSignature
        );
        s.controller = newController;
        s.authorizer = newAuthorizer;
        s.configNonce = nonce;
        emit SpaceAuthorizationUpdated(spaceId, newController, newAuthorizer, nonce);
    }

    function commitTransition(ExperienceDelta calldata d, bytes calldata authorizerSignature)
        external
        returns (bytes32 transitionId, bytes32 nextStateRoot)
    {
        Space storage s = _known(d.spaceId);
        if (d.sequence != s.sequence + 1) revert WrongSequence(s.sequence + 1);
        if (d.prevStateRoot != s.stateRoot) revert WrongRoot(s.stateRoot);
        if (d.deltaCommitment == 0 || d.profileId == 0) revert EmptyCommitment();

        transitionId = keccak256(
            abi.encode(
                EXPERIENCE_DELTA_TYPEHASH,
                d.spaceId,
                d.sequence,
                d.prevStateRoot,
                d.deltaCommitment,
                d.provenanceCommitment,
                d.profileId,
                d.locatorCommitment
            )
        );
        address authorizer = s.authorizer;
        // The transition id is the EIP-712 struct hash of the delta, so it is also what is signed.
        _authorize(authorizer, transitionId, authorizerSignature);

        nextStateRoot = keccak256(abi.encode(MEMORY_STATE_TYPEHASH, d.prevStateRoot, transitionId));
        s.sequence = d.sequence;
        s.stateRoot = nextStateRoot;
        s.transitionId = transitionId;
        emit TransitionCommitted(
            d.spaceId,
            transitionId,
            d.sequence,
            d.prevStateRoot,
            nextStateRoot,
            d.deltaCommitment,
            d.provenanceCommitment,
            d.profileId,
            d.locatorCommitment,
            authorizer
        );
    }

    function head(bytes32 spaceId) external view returns (bytes32 transitionId, bytes32 stateRoot, uint64 sequence) {
        Space storage s = _known(spaceId);
        return (s.transitionId, s.stateRoot, s.sequence);
    }

    function spaceAuthorization(bytes32 spaceId)
        external
        view
        returns (address controller, address authorizer, uint64 configNonce)
    {
        Space storage s = _known(spaceId);
        return (s.controller, s.authorizer, s.configNonce);
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("AgentMemoryState"), keccak256("1"), block.chainid, address(this))
        );
    }

    function _known(bytes32 spaceId) private view returns (Space storage s) {
        s = spaces[spaceId];
        if (s.controller == address(0)) revert UnknownSpace();
    }

    /// @dev Empty signature: the account itself is calling. Otherwise ERC-1271 first when the account
    ///      has code, then ECDSA, so EIP-7702 accounts keep a working key.
    function _authorize(address account, bytes32 structHash, bytes calldata signature) private view {
        if (signature.length == 0) {
            if (msg.sender != account) revert BadSignature();
            return;
        }
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", domainSeparator(), structHash));
        if (account.code.length != 0 && _isValid1271(account, digest, signature)) return;
        if (signature.length != 65) revert BadSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_N || (v != 27 && v != 28)) revert BadSignature();
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0) || signer != account) revert BadSignature();
    }

    /// @dev Copies one word at most, so a hostile account cannot make the caller pay for its return data.
    function _isValid1271(address account, bytes32 digest, bytes calldata signature) private view returns (bool ok) {
        bytes memory data = abi.encodeWithSelector(0x1626ba7e, digest, signature);
        bytes32 word;
        assembly ("memory-safe") {
            ok := staticcall(gas(), account, add(data, 32), mload(data), 0, 32)
            ok := and(ok, gt(returndatasize(), 31))
            word := mload(0)
        }
        ok = ok && word == bytes32(bytes4(0x1626ba7e));
    }
}
