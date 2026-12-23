import { render, screen, waitFor } from '@testing-library/react';
import AdminPage from './page';

const address = 'GADMIN';
const getConfig = jest.fn();
const getAllProposals = jest.fn();
const getTargetAllowlistEvents = jest.fn();
const getLatestLedger = jest.fn();
const isTargetAllowed = jest.fn();
const useWallet = jest.fn();
jest.mock('@/lib/config', () => ({ USE_FIXTURE: false, createQuorumClient: async () => ({ getConfig, getAllProposals, getTargetAllowlistEvents, getLatestLedger, isTargetAllowed }) }));
jest.mock('@/components/WalletProvider', () => ({ useWallet: () => useWallet() }));

beforeEach(() => {
  getConfig.mockResolvedValue({ admin: 'GADMIN', guardian: 'GGUARDIAN', paused: false });
  getAllProposals.mockResolvedValue([{ id: BigInt(1), title: 'Queued', status: 'Queued', queueLedger: 100 }]);
  getTargetAllowlistEvents.mockResolvedValue([]);
  getLatestLedger.mockResolvedValue(50);
  useWallet.mockReturnValue({ address, activeWalletId: 'freighter', connect: jest.fn() });
});

it('shows veto only to the guardian and pause to both authorized roles', async () => {
  const { rerender } = render(<AdminPage />);
  await waitFor(() => expect(screen.getByText('Pause contract')).toBeInTheDocument());
  expect(screen.queryByText('Review and sign veto')).not.toBeInTheDocument();
  expect(screen.getByText('Add target')).toBeInTheDocument();
  useWallet.mockReturnValue({ address: 'GGUARDIAN', activeWalletId: 'freighter', connect: jest.fn() });
  rerender(<AdminPage />);
  expect(screen.getByText('Review and sign veto')).toBeInTheDocument();
  expect(screen.queryByText('Add target')).not.toBeInTheDocument();
  useWallet.mockReturnValue({ address: 'GOTHER', activeWalletId: 'freighter', connect: jest.fn() });
  rerender(<AdminPage />);
  expect(screen.queryByText('Pause contract')).not.toBeInTheDocument();
});
