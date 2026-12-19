import { QuorumClient, MAINNET, TESTNET } from '../src/client';
import type { QuorumClientConfig } from '../src/types';

const GOVERNANCE = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

describe('network presets (#597)', () => {
  it('MAINNET carries the passphrase but no RPC URL', () => {
    expect(MAINNET).toEqual({ networkPassphrase: 'Public Global Stellar Network ; September 2015' });
    expect(MAINNET.rpcUrl).toBeUndefined();
  });

  it('constructing a client without rpcUrl throws a descriptive error', () => {
    expect(() => new QuorumClient({ ...MAINNET, governanceContractId: GOVERNANCE } as QuorumClientConfig))
      .toThrow(/needs an rpcUrl.*Soroban RPC provider/);
  });

  it('a mainnet client works once an rpcUrl is given', () => {
    expect(() => new QuorumClient({ ...MAINNET, rpcUrl: 'https://rpc.example.com', governanceContractId: GOVERNANCE } as QuorumClientConfig))
      .not.toThrow();
    expect(() => new QuorumClient({ ...TESTNET, governanceContractId: GOVERNANCE } as QuorumClientConfig)).not.toThrow();
  });
});
