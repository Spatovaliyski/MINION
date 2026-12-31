const FILES = [
  /^\.env(?:$|[.-])/, // .env, .env.local, .env.md
  /\.env$/,
  /^\.(?:envrc|npmrc|pypirc|netrc|pgpass|htpasswd|dockercfg|git-credentials)$/,
  /^_netrc$/,
  /\.(?:pem|key|p8|p12|pfx|crt|cer|der|csr|jks|keystore|kdbx?|ppk|gpg|pgp|asc|mobileprovision|tfvars|tfstate)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /^(?:.*[._-])?(?:secrets?|credentials?|passwords?|service[._-]?account|client[._-]?secret)(?:[._-].*)?\.(?:json|ya?ml|toml|ini|cfg|conf|properties|xml)$/,
  // Only these names: `password-reset.md` is documentation, and `secrets.ts` is code about secrets.
  /^(?:secrets?|credentials?|passwords?|keys)\.(?:txt|md|csv)$/,
];
const FOLDERS = /(?:^|\/)\.(?:ssh|gnupg|aws|azure|kube|docker)\//;

/**
 * Files that probably hold a secret, by their name alone. Of these only the path gets into the
 * index: what the index knows is given to every agent and shown on every paired device.
 */
export const looksSecret = (path: string): boolean => {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  return FOLDERS.test(lower) || FILES.some(pattern => pattern.test(name));
};
