import { readFileSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { GovernanceError, TokenError, parseGovernanceError, parseTokenError, contractErrorCode, TOKEN_ERROR_MESSAGES, GOVERNANCE_ERROR_MESSAGES, tokenErrorFromCode, governanceErrorFromCode } from '../src/errors';
import { mapGovernanceSimulationError } from '../src/client';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

/** name → code pairs of a `#[contracterror]` enum, read from the Rust source. */
function rustEnum(file: string, name: string): Record<string, number> {
  const src = readFileSync(join(__dirname, '../../contracts', file), 'utf8');
  const body = new RegExp(`pub enum ${name} \\{([^}]*)\\}`).exec(src)![1];
  return Object.fromEntries([...body.matchAll(/(\w+)\s*=\s*(\d+)/g)].map(m => [m[1], Number(m[2])]));
}

/** name → code pairs of a numeric TS enum (drops the reverse mapping). */
const tsEnum = (e: object) => Object.fromEntries(Object.entries(e).filter(([, v]) => typeof v === 'number'));

describe('error enums match the Rust source', () => {
  it('GovernanceError', () => {
    expect(tsEnum(GovernanceError)).toEqual(rustEnum('governance/src/lib.rs', 'GovernanceError'));
  });
  it('TokenError', () => {
    expect(tsEnum(TokenError)).toEqual(rustEnum('token/src/lib.rs', 'TokenError'));
  });
});

describe('parsing raw contract errors', () => {
  it('reads the code from strings and Error objects', () => {
    expect(contractErrorCode('HostError: Error(Contract, #6)')).toBe(6);
    expect(contractErrorCode(new Error('failed: Error(Contract, #12)'))).toBe(12);
    expect(contractErrorCode('Error(WasmVm, InvalidAction)')).toBeUndefined();
  });

  it('maps codes to the right enum', () => {
    expect(parseGovernanceError('Error(Contract, #6)')).toBe(GovernanceError.QuorumNotReached);
    expect(parseTokenError('Error(Contract, #3)')).toBe(TokenError.InsufficientBalance);
  });

  it('rejects codes outside the enum', () => {
    expect(parseGovernanceError('Error(Contract, #99)')).toBeUndefined();
    expect(parseTokenError('Error(Contract, #99)')).toBeUndefined();
  });
});

describe('error messages', () => {
  it('every GovernanceError code has a message', () => {
    for (const code of Object.values(GovernanceError).filter((value): value is GovernanceError => typeof value === 'number')) {
      expect(GOVERNANCE_ERROR_MESSAGES[code]).toBeDefined();
      expect(typeof GOVERNANCE_ERROR_MESSAGES[code]).toBe('string');
      expect(GOVERNANCE_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it('every TokenError code has a message', () => {
    for (const code of Object.values(TokenError).filter((value): value is TokenError => typeof value === 'number')) {
      expect(TOKEN_ERROR_MESSAGES[code]).toBeDefined();
      expect(typeof TOKEN_ERROR_MESSAGES[code]).toBe('string');
      expect(TOKEN_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it('parseGovernanceError and governanceErrorFromCode agree', () => {
    for (const code of Object.values(GovernanceError).filter((value): value is GovernanceError => typeof value === 'number')) {
      expect(parseGovernanceError(`Error(Contract, #${code})`)).toBe(governanceErrorFromCode(code));
    }
  });

  it('parseTokenError and tokenErrorFromCode agree', () => {
    for (const code of Object.values(TokenError).filter((value): value is TokenError => typeof value === 'number')) {
      expect(parseTokenError(`Error(Contract, #${code})`)).toBe(tokenErrorFromCode(code));
    }
  });
});

describe('typed simulation errors', () => {
  it.each(Object.values(GovernanceError).filter((value): value is GovernanceError => typeof value === 'number'))(
    'maps governance error code %i to a readable typed error',
    code => {
      const error = mapGovernanceSimulationError('test_call', new Error(`HostError: Error(Contract, #${code})`));

      expect((error as Error & { code?: number }).code).toBe(code);
      expect(error.message).toMatch(/Proposal not found|Simulation of test_call failed:/);
      expect(error.message.length).toBeGreaterThan(30);
    },
  );
});
