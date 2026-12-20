"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.githubBundleTools = void 0;
exports.executeGitHubBundleTool = executeGitHubBundleTool;

const DEFAULT_MAX_TREE_ENTRIES = 300;
const HARD_MAX_TREE_ENTRIES = 1000;
const MAX_PATHS = 25;
const DEFAULT_MAX_FILE_BYTES = 65536;
const HARD_MAX_FILE_BYTES = 131072;
const DEFAULT_MAX_TOTAL_BYTES = 160000;
const HARD_MAX_TOTAL_BYTES = 220000;
const FETCH_TIMEOUT_MS = 12000;
const FETCH_CONCURRENCY = 5;

const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

exports.githubBundleTools = {
    'github.read-repo-bundle': {
        description: 'Read a repository file tree and/or up to 25 UTF-8 text files from one allowlisted GitHub repository in a single read-only call',
        parameters: {
            type: 'object',
            properties: {
                owner: { type: 'string', description: 'Repository owner' },
                repo: { type: 'string', description: 'Repository name' },
                ref: { type: 'string', description: 'Optional branch, tag, or commit SHA (defaults to HEAD)' },
                includeTree: { type: 'boolean', description: 'Include recursive file and folder tree listing (default false unless paths is omitted)' },
                treePrefix: { type: 'string', description: 'Optional path prefix filter for tree entries (for example "src")' },
                maxTreeEntries: { type: 'integer', description: 'Maximum tree entries to return (default 300, max 1000)' },
                paths: {
                    type: 'array',
                    items: { type: 'string' },
                    maxItems: MAX_PATHS,
                    description: 'Up to 25 file or directory paths to fetch in one call',
                },
                maxFileBytes: { type: 'integer', description: 'Maximum bytes per file before skipping (default 65536, max 131072)' },
                maxTotalBytes: { type: 'integer', description: 'Maximum combined decoded UTF-8 bytes across all returned files (default 160000, max 220000)' },
            },
            required: ['owner', 'repo'],
        },
    },
};

function clampInt(value, fallback, min, max) {
    if (!Number.isInteger(value)) {
        return fallback;
    }
    return Math.min(Math.max(value, min), max);
}

function validateRepoSegment(value, label) {
    if (typeof value !== 'string' || !REPO_SEGMENT_PATTERN.test(value.trim())) {
        throw Object.assign(new Error(`Invalid GitHub ${label}`), { status: 400 });
    }
    return value.trim();
}

function validateRef(ref) {
    if (ref === undefined || ref === null || ref === '') {
        return undefined;
    }
    if (typeof ref !== 'string') {
        throw Object.assign(new Error('ref must be a string'), { status: 400 });
    }
    const trimmed = ref.trim();
    if (!trimmed || trimmed.length > 200 || /[\s?#\\]/.test(trimmed) || trimmed.includes('..') || CONTROL_CHAR_PATTERN.test(trimmed)) {
        throw Object.assign(new Error('Invalid GitHub ref'), { status: 400 });
    }
    return trimmed;
}

function normalizeRepoPath(rawPath, allowEmpty = false) {
    if (typeof rawPath !== 'string') {
        throw Object.assign(new Error('Path must be a string'), { status: 400 });
    }
    const trimmed = rawPath.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed) {
        if (allowEmpty) {
            return '';
        }
        throw Object.assign(new Error('Path must not be empty'), { status: 400 });
    }
    if (trimmed.length > 500 || CONTROL_CHAR_PATTERN.test(trimmed) || /[?#\\]/.test(trimmed)) {
        throw Object.assign(new Error(`Invalid repository path: ${rawPath}`), { status: 400 });
    }
    const segments = trimmed.split('/');
    for (const segment of segments) {
        if (!segment || segment === '.' || segment === '..') {
            throw Object.assign(new Error(`Invalid repository path segment in: ${rawPath}`), { status: 400 });
        }
    }
    return segments.join('/');
}

function encodeRepoPath(normalizedPath) {
    return normalizedPath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

async function githubGetJson(url, configuration, fetchFn) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const response = await fetchFn(url, {
            method: 'GET',
            headers: {
                Authorization: `token ${configuration.token}`,
                Accept: 'application/vnd.github.v3+json',
                'User-Agent': 'EdenOS-MCP-Bridge',
            },
            signal: controller.signal,
            redirect: 'error',
        });
        const text = await response.text();
        let data;
        try {
            data = text ? JSON.parse(text) : null;
        }
        catch {
            data = null;
        }
        return { ok: response.ok, status: response.status, data };
    }
    catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
            return { ok: false, status: 504, data: { message: 'GitHub request timed out' } };
        }
        return { ok: false, status: 502, data: { message: 'GitHub request failed' } };
    }
    finally {
        clearTimeout(timeout);
    }
}

async function fetchOnePath(baseUrl, owner, repo, ref, normalizedPath, maxFileBytes, configuration, fetchFn) {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const url = `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(normalizedPath)}${query}`;
    const response = await githubGetJson(url, configuration, fetchFn);
    if (!response.ok) {
        return {
            path: normalizedPath,
            ok: false,
            status: response.status,
            error: typeof response.data?.message === 'string' ? response.data.message : `GitHub returned HTTP ${response.status}`,
        };
    }
    const payload = response.data;
    if (Array.isArray(payload)) {
        return {
            path: normalizedPath,
            ok: true,
            type: 'dir',
            entries: payload.slice(0, 200).map((entry) => ({
                name: entry.name,
                path: entry.path,
                type: entry.type,
                ...(typeof entry.size === 'number' ? { size: entry.size } : {}),
                ...(typeof entry.sha === 'string' ? { sha: entry.sha } : {}),
            })),
            truncated: payload.length > 200,
        };
    }
    if (!payload || typeof payload !== 'object') {
        return { path: normalizedPath, ok: false, status: 502, error: 'Unexpected GitHub contents response' };
    }
    if (payload.type !== 'file') {
        return {
            path: normalizedPath,
            ok: true,
            type: payload.type || 'unknown',
            ...(typeof payload.sha === 'string' ? { sha: payload.sha } : {}),
            ...(typeof payload.size === 'number' ? { size: payload.size } : {}),
        };
    }
    const declaredSize = typeof payload.size === 'number' ? payload.size : 0;
    const shaField = typeof payload.sha === 'string' ? { sha: payload.sha } : {};
    if (declaredSize > maxFileBytes) {
        return {
            path: normalizedPath,
            ok: true,
            type: 'file',
            ...shaField,
            size: declaredSize,
            skipped: 'too_large',
        };
    }
    if (payload.encoding !== 'base64' || typeof payload.content !== 'string') {
        return {
            path: normalizedPath,
            ok: true,
            type: 'file',
            ...shaField,
            size: declaredSize,
            skipped: 'unsupported_encoding',
        };
    }
    const rawBuffer = Buffer.from(payload.content.replace(/\s+/g, ''), 'base64');
    if (rawBuffer.byteLength > maxFileBytes) {
        return {
            path: normalizedPath,
            ok: true,
            type: 'file',
            ...shaField,
            size: rawBuffer.byteLength,
            skipped: 'too_large',
        };
    }
    if (rawBuffer.includes(0)) {
        return {
            path: normalizedPath,
            ok: true,
            type: 'file',
            ...shaField,
            size: rawBuffer.byteLength,
            skipped: 'binary',
        };
    }
    return {
        path: normalizedPath,
        ok: true,
        type: 'file',
        ...shaField,
        size: rawBuffer.byteLength,
        encoding: 'utf-8',
        _decodedText: rawBuffer.toString('utf8'),
        _decodedBytes: rawBuffer.byteLength,
    };
}

async function executeGitHubBundleTool(toolName, args, configuration) {
    if (toolName !== 'github.read-repo-bundle') {
        throw Object.assign(new Error(`Unknown GitHub bundle tool: ${toolName}`), { status: 400 });
    }
    if (!configuration || configuration.baseUrl !== 'https://api.github.com' || typeof configuration.token !== 'string' || !configuration.token) {
        throw Object.assign(new Error('GitHub configuration is invalid'), { status: 500 });
    }
    const owner = validateRepoSegment(args?.owner, 'owner');
    const repo = validateRepoSegment(args?.repo, 'repo');
    const ref = validateRef(args?.ref);
    const maxTreeEntries = clampInt(args?.maxTreeEntries, DEFAULT_MAX_TREE_ENTRIES, 1, HARD_MAX_TREE_ENTRIES);
    const maxFileBytes = clampInt(args?.maxFileBytes, DEFAULT_MAX_FILE_BYTES, 1024, HARD_MAX_FILE_BYTES);
    const maxTotalBytes = clampInt(args?.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 4096, HARD_MAX_TOTAL_BYTES);
    const rawPaths = args?.paths === undefined ? [] : args.paths;
    if (!Array.isArray(rawPaths)) {
        throw Object.assign(new Error('paths must be an array of file paths'), { status: 400 });
    }
    if (rawPaths.length > MAX_PATHS) {
        throw Object.assign(new Error(`paths supports at most ${MAX_PATHS} entries per call`), { status: 400 });
    }
    const uniquePaths = [...new Set(rawPaths.map((entry) => normalizeRepoPath(entry, false)))];
    const includeTree = typeof args?.includeTree === 'boolean' ? args.includeTree : uniquePaths.length === 0;
    const treePrefix = args?.treePrefix !== undefined && args.treePrefix !== '' ? normalizeRepoPath(args.treePrefix, true) : '';
    const fetchFn = configuration.fetchFn || globalThis.fetch;
    const baseUrl = configuration.baseUrl;

    let treeResult = undefined;
    if (includeTree) {
        const effectiveRef = ref || 'HEAD';
        const treeUrl = `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(effectiveRef)}?recursive=1`;
        const response = await githubGetJson(treeUrl, configuration, fetchFn);
        if (!response.ok) {
            treeResult = {
                ok: false,
                status: response.status,
                error: typeof response.data?.message === 'string' ? response.data.message : `GitHub returned HTTP ${response.status}`,
            };
        }
        else {
            const rawTree = Array.isArray(response.data?.tree) ? response.data.tree : [];
            const filtered = treePrefix
                ? rawTree.filter((item) => typeof item?.path === 'string' && (item.path === treePrefix || item.path.startsWith(`${treePrefix}/`)))
                : rawTree;
            const entries = filtered.slice(0, maxTreeEntries).map((item) => ({
                path: item.path,
                type: item.type,
                ...(typeof item.size === 'number' ? { size: item.size } : {}),
                ...(typeof item.sha === 'string' ? { sha: item.sha } : {}),
            }));
            treeResult = {
                ok: true,
                ...(typeof response.data?.sha === 'string' ? { sha: response.data.sha } : {}),
                ...(treePrefix ? { prefix: treePrefix } : {}),
                totalMatched: filtered.length,
                returned: entries.length,
                truncated: Boolean(response.data?.truncated) || filtered.length > maxTreeEntries,
                entries,
            };
        }
    }

    const rawFiles = [];
    for (let index = 0; index < uniquePaths.length; index += FETCH_CONCURRENCY) {
        const batch = uniquePaths.slice(index, index + FETCH_CONCURRENCY);
        const batchResults = await Promise.all(
            batch.map((filePath) => fetchOnePath(baseUrl, owner, repo, ref, filePath, maxFileBytes, configuration, fetchFn))
        );
        rawFiles.push(...batchResults);
    }

    let totalBytes = 0;
    const files = rawFiles.map((item) => {
        if (item._decodedText === undefined) {
            return item;
        }
        const { _decodedText, _decodedBytes, ...rest } = item;
        if (totalBytes + _decodedBytes > maxTotalBytes) {
            return {
                ...rest,
                skipped: 'budget_exceeded',
            };
        }
        totalBytes += _decodedBytes;
        return {
            ...rest,
            content: _decodedText,
        };
    });

    return {
        owner,
        repo,
        ref: ref || 'HEAD',
        totalBytes,
        maxTotalBytes,
        ...(treeResult !== undefined ? { tree: treeResult } : {}),
        files,
    };
}
