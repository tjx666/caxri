import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createDoctorCommand, DOCTOR_SPAWN_OPTIONS } from '../doctor-changed';

describe('createDoctorCommand', () => {
    it('scans the changed files against origin/main, including new files not yet committed', () => {
        expect(createDoctorCommand({})).toEqual([
            'run',
            'doctor',
            '--',
            '--scope',
            'changed',
            '--base',
            'origin/main',
            '--include-untracked',
        ]);
    });

    it('uses the requested base', () => {
        expect(createDoctorCommand({ CAXRI_REACT_DOCTOR_BASE: ' abc123 ' })).toContain('abc123');
    });

    it('scans everything for an initial branch push that has no base', () => {
        expect(createDoctorCommand({ CAXRI_REACT_DOCTOR_BASE: '0'.repeat(40) })).toEqual([
            'run',
            'doctor',
        ]);
    });

    it('keeps stdin non-TTY so react-doctor never hangs on interactive prompts in a PTY', () => {
        expect(DOCTOR_SPAWN_OPTIONS.stdio).toEqual(['ignore', 'inherit', 'inherit']);
    });

    it('passes --yes in the root doctor script', () => {
        const manifest = JSON.parse(
            readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8'),
        ) as { scripts?: Partial<Record<string, string>> };
        expect(manifest.scripts?.doctor?.split(/\s+/u)).toContain('--yes');
    });
});
