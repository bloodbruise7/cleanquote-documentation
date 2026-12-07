import {
  configuredOrigin,
  isSameOrigin,
  privateHeaders,
} from '../../lib/auth.ts?real';

let currentIdentity = null;

export function setIdentity(identity) {
  currentIdentity = identity;
}

export async function getIdentity() {
  return typeof currentIdentity === 'function'
    ? currentIdentity()
    : currentIdentity;
}

export { configuredOrigin, isSameOrigin, privateHeaders };
