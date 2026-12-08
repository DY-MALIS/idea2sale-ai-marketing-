import { expect, it } from 'vitest';
import { normalizeFacebookScanHistoryResult } from '../../src/lib/facebookScanHistory';
import type { FacebookScanResult } from '../../src/types';

it('preserves live-search and activity metadata when restoring scan history', () => {
  const restored = normalizeFacebookScanHistoryResult({
    success: true,
    query: 'training competitors',
    scanMode: 'competitor_activity',
    webBusinessesFound: 12,
    webSearchAvailable: true,
    activityWindow: { startDate: '2026-09-10', endDate: '2026-09-16' },
    customerInsights: {
      whatTheyBought: [],
      whatTheyLike: [],
      contentDesires: [],
      targetPersonas: [],
    },
    competitors: [],
    potentialLeads: [],
    videoPlan: [],
    summaryReport: '',
  });

  expect(restored).toMatchObject({
    webBusinessesFound: 12,
    webSearchAvailable: true,
    activityWindow: { startDate: '2026-09-10', endDate: '2026-09-16' },
  });
});

it('drops malformed activity metadata while normalizing missing arrays', () => {
  const restored = normalizeFacebookScanHistoryResult({
    activityWindow: { startDate: 'not-a-date', endDate: '2026-09-16' },
  });

  expect(restored?.activityWindow).toBeUndefined();
  expect(restored?.competitors).toEqual([]);
  expect(restored?.potentialLeads).toEqual([]);
});

it('migrates the retired competitor-customer mode into the unified competitor scan', () => {
  const restored = normalizeFacebookScanHistoryResult({
    scanMode: 'competitor_customers',
  });

  expect(restored?.scanMode).toBe('competitor_activity');
});

it('hides a repeated saved lead while keeping distinct branches', () => {
  const common = { businessName: 'Enso Café', evidenceSourceUrl: 'https://enso-cafe.example/', address: 'Street 240' };
  const restored = normalizeFacebookScanHistoryResult({
    potentialLeads: [
      { ...common, phone: '+855 (0) 78 626 240' },
      { ...common, phone: '+855 78 626 240' },
      { ...common, phone: '+855 12 111 222', address: 'Street 250' },
    ] as FacebookScanResult['potentialLeads'],
  });

  expect(restored?.potentialLeads).toHaveLength(2);
});
