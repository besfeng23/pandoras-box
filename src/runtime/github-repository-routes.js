'use strict';

// Non-secret deployment policy. These bindings select a credential and can
// never add a repository to the Vault account's authorized resources.
const installations = [
    {
        accountId: 'github-primary',
        repository: 'besfeng23/Calibugan',
        connectorUid: 'github/pandora',
        installationId: '173093145',
    },
];

function repositoryRoutes(account) {
    const routes = new Map();
    const bindings = installations.filter(binding => binding.accountId === account.id);
    if (!bindings.length) return undefined;
    for (const repository of account.allowedRepositories) {
        const key = repository.trim().toLowerCase();
        const matches = bindings.filter(binding => binding.repository.toLowerCase() === key);
        if (matches.length > 1) throw new Error('Ambiguous GitHub installation binding');
        // Keep existing Vault authorization for catalog repositories. No
        // installation route can ever retry as a catalog route.
        routes.set(key, matches.length
            ? { kind: 'installation', ...matches[0] }
            : { kind: 'catalog', repository });
    }
    return routes;
}

module.exports = { repositoryRoutes };
