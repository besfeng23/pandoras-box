'use strict';

// Non-secret deployment policy. These bindings select a credential and can
// never add a repository to the Vault account's authorized resources.
const installations = [
    {
        accountId: 'github-primary',
        owner: 'besfeng23',
        connectorUid: 'github/pandora',
        installationId: '173093145',
    },
];

const REPOSITORY_PATTERN = /^([^/\s]+)\/([^/\s]+)$/;

function parseRepository(value) {
    const trimmed = String(value || '').trim();
    const match = trimmed.match(REPOSITORY_PATTERN);
    if (!match) return undefined;
    return {
        fullName: trimmed,
        key: trimmed.toLowerCase(),
        owner: match[1].toLowerCase(),
        repo: match[2].toLowerCase(),
    };
}

function installationBindings(account) {
    return installations.filter(binding => binding.accountId === account.id);
}

function repositoryRoutes(account) {
    const bindings = installationBindings(account);
    if (!bindings.length) return undefined;

    // Snapshot allowed repositories at creation time so later mutations to
    // account.allowedRepositories can never expand routing authority.
    const exactAllowed = new Map();
    const wildcardOwners = new Set();
    for (const entry of account.allowedRepositories || []) {
        const parsed = parseRepository(entry);
        if (!parsed) continue;
        if (parsed.repo === '*') {
            wildcardOwners.add(parsed.owner);
        } else if (!exactAllowed.has(parsed.key)) {
            exactAllowed.set(parsed.key, parsed.fullName);
        }
    }

    function matchBinding(key, owner) {
        const matches = bindings.filter(binding => (
            (binding.repository && binding.repository.toLowerCase() === key)
            || (binding.owner && binding.owner.toLowerCase() === owner)
        ));
        if (matches.length > 1) throw new Error('Ambiguous GitHub installation binding');
        return matches[0];
    }

    return {
        get(fullName, requestedFullName) {
            const parsed = parseRepository(fullName);
            if (!parsed || parsed.repo === '*') return undefined;
            const exact = exactAllowed.get(parsed.key);
            if (!exact && !wildcardOwners.has(parsed.owner)) return undefined;
            const canonicalRepo = exact
                || (requestedFullName && parseRepository(requestedFullName)?.key === parsed.key
                    ? String(requestedFullName).trim()
                    : parsed.fullName);
            const binding = matchBinding(parsed.key, parsed.owner);
            // Keep existing Vault authorization for catalog repositories. No
            // installation route can ever retry as a catalog route.
            return binding
                ? {
                    kind: 'installation',
                    accountId: binding.accountId,
                    repository: canonicalRepo,
                    connectorUid: binding.connectorUid,
                    installationId: binding.installationId,
                }
                : { kind: 'catalog', repository: canonicalRepo };
        },
    };
}

module.exports = { repositoryRoutes, installationBindings };
