'use strict';

// Role based access control.
//   owner    - everything, including financial settings, gateway settings and users
//   admin    - every operational module, but not settings or team
//   employee - only the modules the owner ticks for them

const U = require('./util');

const ALL = U.MODULES.map(([key]) => key);

function permissionsOf(admin) {
  if (!admin) return [];
  if (admin.role === 'owner') return ALL.slice();
  if (admin.role === 'admin') return ALL.filter((m) => m !== 'settings' && m !== 'team');
  try {
    const list = JSON.parse(admin.permissions || '[]');
    return Array.isArray(list) ? list.filter((m) => ALL.includes(m)) : [];
  } catch (_) {
    return [];
  }
}

function canAccess(admin, moduleKey) {
  return permissionsOf(admin).includes(moduleKey);
}

function isOwner(admin) {
  return Boolean(admin && admin.role === 'owner');
}

/** Employees may not delete records or change money settings. */
function canDelete(admin) {
  return Boolean(admin && (admin.role === 'owner' || admin.role === 'admin'));
}

module.exports = { ALL, permissionsOf, canAccess, isOwner, canDelete };
