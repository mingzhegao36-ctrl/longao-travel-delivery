import type { BannerNotice } from '@/components/BusinessUI';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Catalog } from '@/lib/longao/types';
import type { StaffApi } from '@/lib/longao/staff-api';

export function useCatalogDirectory(api: StaffApi) {
  const [catalog, setCatalog] = useState<Catalog>({ routes: [], stations: [], trips: [] });
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  const reads = useRef(0);
  const load = useCallback(async () => {
    const request = ++reads.current;
    const value = await api.request<Catalog>('/admin/catalog');
    if (reads.current === request) {
      setCatalog(value);
      setReady(true);
    }
  }, [api]);

  useEffect(() => {
    const scope = epoch.current;
    void load().catch(error => {
      if (scope === epoch.current) setMessage({ tone: 'error', text: error.message });
    });
    const generation = epoch;
    const requests = reads;
    return () => {
      generation.current++;
      requests.current++;
    };
  }, [load]);

  async function run(work: () => Promise<void>) {
    const scope = epoch.current;
    setBusy(true);
    setMessage(undefined);
    try {
      await work();
    } catch (error) {
      if (scope === epoch.current) setMessage({ tone: 'error', text: error instanceof Error ? error.message : '操作未完成' });
    } finally {
      if (scope === epoch.current) setBusy(false);
    }
  }

  function applyCatalog(value?: Catalog) {
    reads.current++;
    if (value) setCatalog(value);
  }

  return { catalog, ready, applyCatalog, epoch, load, busy, message, setMessage, run };
}
