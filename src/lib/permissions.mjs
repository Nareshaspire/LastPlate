export const ROLE_PERMISSIONS = {
  owner: [
    'org:read',
    'org:write',
    'stores:manage',
    'members:manage',
    'listings:read',
    'listings:write',
    'orders:read',
    'orders:verify',
    'orders:manage',
    'analytics:read',
    'audit:read',
    'apikeys:manage',
    'webhooks:manage'
  ],
  manager: [
    'org:read',
    'stores:manage',
    'listings:read',
    'listings:write',
    'orders:read',
    'orders:verify',
    'orders:manage',
    'analytics:read',
    'audit:read'
  ],
  cashier: [
    'org:read',
    'listings:read',
    'orders:read',
    'orders:verify'
  ]
};

export function getPermissionsForRole(role) {
  return Object.hasOwn(ROLE_PERMISSIONS, role) ? ROLE_PERMISSIONS[role] : [];
}
