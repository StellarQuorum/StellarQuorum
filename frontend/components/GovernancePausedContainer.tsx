'use client';

import { useEffect, useState } from 'react';
import GovernancePausedBanner from './GovernancePausedBanner';
import { USE_FIXTURE } from '@/lib/config';

export default function GovernancePausedContainer() {
  const [isPaused, setIsPaused] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    async function checkPausedStatus() {
      try {
        if (USE_FIXTURE) {
          setIsPaused(false);
          setIsLoading(false);
          return;
        }

        const { createQuorumClient } = await import('@/lib/config');
        const client = await createQuorumClient();
        const config = await client.getConfig();
        setIsPaused(config.paused);
      } catch (error) {
        console.error('Failed to fetch governance config:', error);
      } finally {
        setIsLoading(false);
      }
    }

    checkPausedStatus();
  }, []);

  if (isLoading || !isPaused) return null;
  return <GovernancePausedBanner />;
}
