import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { selectedTestCandidates } from '../check';
import { contractTestCandidates } from '../contract-test-candidates';

const ATOMIC_WRITE_CONTRACT = 'scripts/__tests__/atomic-write-contract.test.ts';

describe('atomic-write contract selection', () => {
    it('selects the contract for a changed or removed tooling script', () => {
        expect(contractTestCandidates(['scripts/build-alerter.ts'], [])).toContain(
            ATOMIC_WRITE_CONTRACT,
        );
        expect(
            contractTestCandidates([], ['.agents/skills/switch-worktree/scripts/repo.ts']),
        ).toContain(ATOMIC_WRITE_CONTRACT);
    });

    it('skips tests and paths the contract does not scan', () => {
        expect(
            contractTestCandidates(
                [
                    'scripts/__tests__/install-script.test.ts',
                    '.agents/skills/debug/SKILL.md',
                    'apps/server/src/index.ts',
                ],
                [],
            ),
        ).not.toContain(ATOMIC_WRITE_CONTRACT);
    });
});

const LOGGING_CONTRACT = 'scripts/__tests__/logging-contract.test.ts';

describe('logging contract selection', () => {
    it('selects the contract for a changed production source', () => {
        expect(
            contractTestCandidates(['apps/server/src/domains/agents/lifecycle-projection.ts'], []),
        ).toContain(LOGGING_CONTRACT);
        expect(
            contractTestCandidates(['apps/desktop/src/renderer/components/app.tsx'], []),
        ).toContain(LOGGING_CONTRACT);
    });

    it('skips tests and paths outside the scanned sources', () => {
        expect(
            contractTestCandidates(
                [
                    'apps/server/src/domains/agents/__tests__/lifecycle.test.ts',
                    'apps/server/src/domains/agents/lifecycle.test.ts',
                    'e2e/agent-delegation.e2e.ts',
                    'scripts/build-alerter.ts',
                    'apps/server/package.json',
                ],
                [],
            ),
        ).not.toContain(LOGGING_CONTRACT);
    });
});

const NETWORK_EGRESS_INVENTORY = 'scripts/__tests__/network-egress-inventory.test.ts';

describe('network egress inventory selection', () => {
    it('selects the inventory for a changed or removed scanned source and for security.md', () => {
        expect(
            contractTestCandidates(['apps/server/src/domains/external-status/github.ts'], []),
        ).toContain(NETWORK_EGRESS_INVENTORY);
        expect(
            contractTestCandidates(
                ['apps/mobile/src/features/connection/expo-mobile-gateway-runtime.ts'],
                [],
            ),
        ).toContain(NETWORK_EGRESS_INVENTORY);
        expect(
            contractTestCandidates(['packages/client/src/supervise/client-handshake.ts'], []),
        ).toContain(NETWORK_EGRESS_INVENTORY);
        expect(contractTestCandidates([], ['apps/desktop/src/main/link-favicons.ts'])).toContain(
            NETWORK_EGRESS_INVENTORY,
        );
        expect(
            contractTestCandidates(
                ['.agents/skills/project-architecture/references/security.md'],
                [],
            ),
        ).toContain(NETWORK_EGRESS_INVENTORY);
    });

    it('skips tests and sources outside the scanned roots', () => {
        expect(
            contractTestCandidates(
                [
                    'apps/server/src/domains/external-status/__tests__/github.test.ts',
                    'apps/desktop/src/renderer/components/app.tsx',
                    'apps/desktop/src/preload/index.ts',
                    'packages/protocol/src/index.ts',
                ],
                [],
            ),
        ).not.toContain(NETWORK_EGRESS_INVENTORY);
    });
});

describe('Agent provider capability contract selection', () => {
    const DESKTOP =
        'apps/desktop/src/renderer/src/features/primary-sidebar/__tests__/session-rename-draft.test.ts';
    const MOBILE = 'apps/mobile/src/features/sessions/__tests__/session-management-model.test.ts';

    it('selects the Desktop and Mobile capability tables when the provider catalog changes', () => {
        const selected = contractTestCandidates(['packages/protocol/src/agent/agents.ts'], []);
        expect(selected).toContain(DESKTOP);
        expect(selected).toContain(MOBILE);
    });

    it('skips them for other protocol sources', () => {
        expect(
            contractTestCandidates(['packages/protocol/src/agent/agent-chat.ts'], []),
        ).not.toContain(DESKTOP);
    });
});

describe('test placement contract selection', () => {
    const PLACEMENT = 'scripts/__tests__/test-placement-contract.test.ts';

    it('selects the placement contract when a test file changes', () => {
        expect(contractTestCandidates(['apps/server/src/domains/foo/bar.test.ts'], [])).toContain(
            PLACEMENT,
        );
        expect(
            contractTestCandidates(['apps/desktop/src/renderer/src/foo.test.tsx'], []),
        ).toContain(PLACEMENT);
    });

    it('skips it for non-test sources and deletions', () => {
        expect(contractTestCandidates(['apps/server/src/domains/foo/bar.ts'], [])).not.toContain(
            PLACEMENT,
        );
        expect(
            contractTestCandidates([], ['apps/server/src/domains/foo/bar.test.ts']),
        ).not.toContain(PLACEMENT);
    });
});

describe('Vitest config contract selection', () => {
    const VITEST_CONFIG_CONTRACT = 'scripts/__tests__/vitest-config-contract.test.ts';

    it('selects the Vitest config contract when a .test.ts file changes', () => {
        expect(contractTestCandidates(['apps/server/src/domains/foo/bar.test.ts'], [])).toContain(
            VITEST_CONFIG_CONTRACT,
        );
    });

    it('skips it for non-test sources, .test.tsx files, and pure deletions', () => {
        expect(contractTestCandidates(['apps/server/src/domains/foo/bar.ts'], [])).not.toContain(
            VITEST_CONFIG_CONTRACT,
        );
        expect(
            contractTestCandidates(['apps/desktop/src/renderer/src/foo.test.tsx'], []),
        ).not.toContain(VITEST_CONFIG_CONTRACT);
        expect(
            contractTestCandidates([], ['apps/server/src/domains/foo/bar.test.ts']),
        ).not.toContain(VITEST_CONFIG_CONTRACT);
    });
});

describe('SSH Host vocabulary contract selection', () => {
    const VOCABULARY = 'scripts/__tests__/ssh-host-vocabulary.test.ts';

    it('selects the vocabulary contract for scanned roots and GLOSSARY.md', () => {
        expect(
            contractTestCandidates(
                ['apps/desktop/src/renderer/src/stores/workbench-terminal-reads.ts'],
                [],
            ),
        ).toContain(VOCABULARY);
        expect(contractTestCandidates(['docs/testing.md'], [])).toContain(VOCABULARY);
        expect(contractTestCandidates(['GLOSSARY.md'], [])).toContain(VOCABULARY);
    });

    it('skips allowed files, non-scanned roots, and pure deletions', () => {
        expect(contractTestCandidates(['docs/adr/0001-example.md'], [])).not.toContain(VOCABULARY);
        expect(contractTestCandidates(['docs/architecture-debt.md'], [])).not.toContain(VOCABULARY);
        expect(contractTestCandidates([VOCABULARY], [])).not.toContain(VOCABULARY);
        expect(contractTestCandidates(['apps/cli/src/main.ts'], [])).not.toContain(VOCABULARY);
        expect(contractTestCandidates([], ['docs/testing.md'])).not.toContain(VOCABULARY);
    });
});

describe('Mobile runtime browser contract selection', () => {
    const BROWSER_TEST = 'apps/mobile/scripts/__tests__/mobile-runtime.browser.test.ts';

    it('selects the browser bundle test when bundled Mobile feature sources change', () => {
        expect(
            contractTestCandidates(
                ['apps/mobile/src/features/connection/use-mobile-client-controller.ts'],
                [],
            ),
        ).toContain(BROWSER_TEST);
        expect(
            contractTestCandidates(['apps/mobile/src/features/terminal/use-live-terminal.ts'], []),
        ).toContain(BROWSER_TEST);
        expect(
            contractTestCandidates(
                ['apps/mobile/src/features/read-cache/read-cache-context.tsx'],
                [],
            ),
        ).toContain(BROWSER_TEST);
    });

    it('skips tests and unbundled Mobile features', () => {
        expect(
            contractTestCandidates(
                ['apps/mobile/src/features/connection/__tests__/reconnect-lifecycle.test.ts'],
                [],
            ),
        ).not.toContain(BROWSER_TEST);
        expect(
            contractTestCandidates(['apps/mobile/src/features/settings/settings-screen.tsx'], []),
        ).not.toContain(BROWSER_TEST);
    });
});

describe('bundled extension localization contract selection', () => {
    const EXTENSION_L10N = 'scripts/__tests__/extension-l10n-bundles.test.ts';

    it('selects the extension l10n contract for changed or removed Git and Status extension sources and manifests', () => {
        expect(contractTestCandidates(['extensions/git/src/commands.ts'], [])).toContain(
            EXTENSION_L10N,
        );
        expect(
            contractTestCandidates(['extensions/status/l10n/bundle.l10n.zh-cn.json'], []),
        ).toContain(EXTENSION_L10N);
        expect(contractTestCandidates(['extensions/git/package.nls.zh-cn.json'], [])).toContain(
            EXTENSION_L10N,
        );
        expect(
            contractTestCandidates([], ['extensions/status/src/status-server-text.ts']),
        ).toContain(EXTENSION_L10N);
    });

    it('skips extension unit tests and unrelated paths', () => {
        expect(
            contractTestCandidates(
                [
                    'extensions/status/src/__tests__/status-tree.test.ts',
                    'extensions/status/src/status-tree.test.ts',
                    'apps/server/src/domains/git/index.ts',
                ],
                [],
            ),
        ).not.toContain(EXTENSION_L10N);
    });
});

describe('deleted harness and skill Markdown test selection', () => {
    it('routes removed harness hooks and nested skill Markdown references to their owning contract suites', async () => {
        const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
        const selected = await selectedTestCandidates(
            repoRoot,
            [],
            ['.agents/hooks.json', '.agents/skills/switch-worktree/references/removed.md'],
        );
        expect(selected).toContain('.agents/skills/acceptance/scripts/project-hook.test.ts');
        expect(selected).toContain('scripts/__tests__/skill-invocation.test.ts');
        expect(selected).toContain(
            '.agents/skills/switch-worktree/scripts/switch-worktree.test.ts',
        );
    });
});
