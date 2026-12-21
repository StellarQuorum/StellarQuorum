import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CreatePage from './page';

jest.mock('@/components/WalletProvider', () => ({ useWallet: () => ({ address: null, activeWalletId: null }) }));

jest.mock('@/lib/config', () => ({ USE_FIXTURE: false, createQuorumClient: async () => ({ getConfig: async () => ({ votingPeriod: 17_280 }) }) }));

it('shows the contract voting window in the form and review step', async () => {
  render(<CreatePage />);
  await waitFor(() => expect(screen.getByText('1 day')).toBeInTheDocument());
  expect(screen.queryByRole('combobox', { name: 'Voting Duration' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Title' } });
  fireEvent.change(screen.getByLabelText('Description *'), { target: { value: 'Description' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  expect(screen.getByText('1 day')).toBeInTheDocument();
});
