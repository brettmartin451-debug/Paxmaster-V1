/**
 * Phase 0 Security TDD Specification Tests for PaxMaster Firestore Rules.
 * Verifies that all "Dirty Dozen" adversarial payloads are rejected (PERMISSION_DENIED)
 * and legitimate owner-verified writes succeed.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  actor: { uid: string; emailVerified: boolean } | null;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'DENY' | 'ALLOW';
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Cross-user PII profile read',
    actor: { uid: 'userB', emailVerified: true },
    operation: 'get',
    path: '/users/userA',
    expected: 'DENY',
  },
  {
    id: 2,
    name: 'Cross-user subcollection list',
    actor: { uid: 'userB', emailVerified: true },
    operation: 'list',
    path: '/users/userA/cards',
    expected: 'DENY',
  },
  {
    id: 3,
    name: 'Unverified email write attempt',
    actor: { uid: 'userA', emailVerified: false },
    operation: 'create',
    path: '/users/userA/cards/CPX-0001',
    payload: { ownerId: 'userA', id: 'CPX-0001', name: 'Groudon', set: 'Paradox Rift', condition: 'NM', status: 'in_stock', placement: 'display_case', market: 85 },
    expected: 'DENY',
  },
  {
    id: 4,
    name: 'Identity spoofing via mismatched ownerId',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'create',
    path: '/users/userA/cards/CPX-0001',
    payload: { ownerId: 'userB', id: 'CPX-0001', name: 'Groudon', set: 'Paradox Rift', condition: 'NM', status: 'in_stock', placement: 'display_case', market: 85 },
    expected: 'DENY',
  },
  {
    id: 5,
    name: 'Shadow field injection on profile create',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'create',
    path: '/users/userA',
    payload: { ownerId: 'userA', email: 'a@example.com', schema: 'cardpax-catalog-v1', counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 }, isAdmin: true },
    expected: 'DENY',
  },
  {
    id: 6,
    name: 'Shadow field injection on card update',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'update',
    path: '/users/userA/cards/CPX-0001',
    payload: { ghostField: 'pwned' },
    expected: 'DENY',
  },
  {
    id: 7,
    name: 'Immutable ownerId mutation on update',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'update',
    path: '/users/userA/cards/CPX-0001',
    payload: { ownerId: 'userB' },
    expected: 'DENY',
  },
  {
    id: 8,
    name: 'Client-forged timestamp on create',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'create',
    path: '/users/userA/cards/CPX-0001',
    payload: { ownerId: 'userA', id: 'CPX-0001', name: 'Groudon', createdAt: '1999-01-01T00:00:00Z' },
    expected: 'DENY',
  },
  {
    id: 9,
    name: 'Invalid document ID characters (ID poisoning)',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'create',
    path: '/users/userA/cards/bad$id!with%chars',
    payload: { ownerId: 'userA', id: 'bad$id!with%chars', name: 'Groudon' },
    expected: 'DENY',
  },
  {
    id: 10,
    name: 'Oversized notes string (value/size poisoning)',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'update',
    path: '/users/userA/cards/CPX-0001',
    payload: { notes: 'X'.repeat(5000) },
    expected: 'DENY',
  },
  {
    id: 11,
    name: 'Orphaned subcollection create without parent user profile',
    actor: { uid: 'newUser', emailVerified: true },
    operation: 'create',
    path: '/users/newUser/cards/CPX-0001',
    payload: { ownerId: 'newUser', id: 'CPX-0001', name: 'Pikachu' },
    expected: 'DENY',
  },
  {
    id: 12,
    name: 'Malicious non-image URI in customPhotos',
    actor: { uid: 'userA', emailVerified: true },
    operation: 'create',
    path: '/users/userA/customPhotos/CPX-0001',
    payload: { ownerId: 'userA', cardId: 'CPX-0001', dataUrl: 'javascript:alert(1)' },
    expected: 'DENY',
  },
];
