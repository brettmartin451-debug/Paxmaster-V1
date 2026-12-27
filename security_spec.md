# PaxMaster Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict PII Isolation**: `/users/{userId}` holds owner email PII and is strictly readable/writable ONLY by `isOwner(userId)`. Shared workspace counters and shop name live in the PII-free `/users/{userId}/meta/workspace` document.
2. **Tiered Multi-App Workspace RBAC**:
   - **Owner (`isOwner(userId)`)**: Full control over `/users/{userId}`, inventory, cost basis, bulk boxes, team members, and invite codes.
   - **Co-Owner (`role == 'co_owner'` & `status == 'active'`)**: Full live inventory management (including cost basis and deletions) on the shared workspace, without reading owner email PII or managing invite codes.
   - **Assistant (`role == 'assistant'` & `status == 'active'`)**: Live simultaneous read, intake (`create`), Sell Mode / hold / label / price updates, and operational cataloging — strictly blocked from modifying `cost_basis` / `basis_note`, deleting cards or bulk boxes, editing invite codes, or escalating their own role.
3. **Invite-Verified Membership Creation**: A non-owner can ONLY create `/users/{userId}/members/{request.auth.uid}` if `/workspaceInvites/{inviteCode}` exists, is `active == true`, targets `workspaceOwnerId == userId`, and strictly matches `incoming().role == invite.data.role`.
4. **Verified Email Requirement**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
5. **Master Gate & Instant Revocation**: Subcollection reads/writes validate parent workspace existence and active membership (`status == 'active'`). Revoking a member immediately terminates all subcollection access.
6. **Path Variable Hardening & Strict Schemas**: All IDs match `^[a-zA-Z0-9_-]+$` (`<= 128` chars), all strings/arrays have explicit `.size()` ceilings, `ownerId` and `createdAt` are immutable, timestamps enforce `request.time`, and every create/update strictly allowlists keys.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-User PII Read**: Active Assistant B tries `get(/users/userA)`.
2. **Unauthorized Inventory List**: Uninvited User C tries `list(/users/userA/cards)`.
3. **Self-Role Escalation on Join**: User B has an `'assistant'` invite code but attempts to create `/users/userA/members/userB` with `role: "co_owner"`.
4. **Revoked Invite Replay**: User B attempts to join using an invite code with `active: false`.
5. **Assistant Role Self-Promotion on Update**: Active Assistant B tries to update `/users/userA/members/userB` to `role: "co_owner"`.
6. **Assistant Cost Basis Tampering**: Active Assistant B attempts to update `cost_basis` on `/users/userA/cards/CPX-0001`.
7. **Assistant Destructive Delete**: Active Assistant B attempts to `delete` `/users/userA/cards/CPX-0001` or `/users/userA/bulkBoxes/BOX-01`.
8. **Invite Scraping (`allow list`)**: User C tries `list(/workspaceInvites)` without owning the workspace.
9. **Unverified Email Write**: User A with `email_verified: false` attempts to create a card or invite.
10. **Shadow / Ghost Field Injection**: Any user includes an unexpected field `isAdmin: true` in a card, member, or invite payload.
11. **Client-Forged Timestamp / Immutable Field Tampering**: Client sends a backdated `createdAt` or alters `ownerId` during update.
12. **ID Poisoning & Malicious Photo URI**: Writing a 200-char ID or `javascript:alert(1)` inside `customPhotos/{cardId}.dataUrl`.
