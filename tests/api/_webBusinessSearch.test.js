import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ webSearch: vi.fn(), lookup: vi.fn() }));
vi.mock('../../api/_openrouter.js', () => ({ generateOpenRouterWebSearch: mocks.webSearch }));
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }));

import { fetchPublicPageIdentity, searchBusinessesOnWeb, urlIsReachable } from '../../api/_webBusinessSearch.js';

beforeEach(() => {
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('reads the Page logo placement separately from cover and preview images', async () => {
  const html = `<html><head>
    <meta content="A public cafe" property="og:description">
    <meta content="/preview.png" property="og:image">
    <link href="/favicon.png" rel="icon">
    <title>Kafe Dating</title></head><body>
    <img src="/cover.png" class="cover-banner" alt="Cover photo">
    <img src="/avatar.png" class="profile-avatar" alt="Kafe profile photo">
    </body></html>`;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(html, { headers: { 'content-type': 'text/html' } })));

  const page = await fetchPublicPageIdentity('https://public.example.com/');

  expect(page.description).toBe('A public cafe');
  expect(page.imageCandidates).toEqual([
    { url: 'https://public.example.com/avatar.png', placement: 'profile photo' },
    { url: 'https://public.example.com/cover.png', placement: 'cover photo' },
    { url: 'https://public.example.com/favicon.png', placement: 'site icon' },
    { url: 'https://public.example.com/preview.png', placement: 'page preview' },
  ]);
});

it('marks a social avatar as belonging to the Page only when its label names that Page', async () => {
  const html = '<title>Kafe Dating | Facebook</title><img alt="Other Cafe profile photo" src="/other.png"><img alt="Kafe Dating profile photo" src="/owner.png"><img alt="Profile photo" src="/generic.png">';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(html, { headers: { 'content-type': 'text/html' } })));
  const page = await fetchPublicPageIdentity('https://www.facebook.com/kafe.dating/');
  expect(page.imageCandidates).toEqual([
    { url: 'https://www.facebook.com/other.png', placement: 'profile photo', ownerImage: false },
    { url: 'https://www.facebook.com/owner.png', placement: 'profile photo', ownerImage: true },
    { url: 'https://www.facebook.com/generic.png', placement: 'profile photo', ownerImage: true },
  ]);
});

it('keeps official LinkedIn organization pages found by live search', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [{
        name: 'Cambodia Academy',
        businessType: 'Training',
        linkedinUrl: 'https://www.linkedin.com/company/cambodia-academy/',
        sourceUrl: 'https://academy.example.com',
      }],
    }),
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const [business] = await searchBusinessesOnWeb({ searchTerms: 'training competitors' });

  expect(business.linkedinUrl).toBe('https://www.linkedin.com/company/cambodia-academy/');
});

it('uses website evidence and excludes TikTok-only customer leads', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Website Cafe', website: 'https://website-cafe.example.com', tiktokUrl: 'https://www.tiktok.com/@websitecafe', sourceUrl: 'https://website-cafe.example.com/contact' },
    { name: 'TikTok Only Cafe', sourceUrl: 'https://www.tiktok.com/@onlycafe' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses).toHaveLength(1);
  expect(businesses[0]).toMatchObject({ businessName: 'Website Cafe', tiktokUrl: '', sourceUrl: 'https://website-cafe.example.com/contact' });
});

it('drops personal LinkedIn profiles from business results', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [{
        name: 'Cambodia Academy',
        linkedinUrl: 'https://www.linkedin.com/in/private-person/',
        sourceUrl: 'https://academy.example.com',
      }],
    }),
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const [business] = await searchBusinessesOnWeb({ searchTerms: 'training competitors' });

  expect(business.linkedinUrl).toBe('');
});

it('rejects a LinkedIn organization URL with no organization identifier', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Unidentified organization', sourceUrl: 'https://www.linkedin.com/company/' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'training companies' });

  expect(businesses).toEqual([]);
});

it('merges complementary search passes and keeps more than twelve verified businesses', async () => {
  const batches = Array.from({ length: 4 }, (_, batch) => ({
    businesses: Array.from({ length: 6 }, (_, index) => ({
      name: `Local Business ${batch * 6 + index + 1}`,
      businessType: 'Local shop',
      phone: `012 000 ${batch}${index}`,
      sourceUrl: `https://business-${batch}-${index}.example.com`,
    })),
  }));
  batches.forEach((batch) => mocks.webSearch.mockResolvedValueOnce({ content: JSON.stringify(batch) }));
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'local shops' });

  expect(mocks.webSearch).toHaveBeenCalledTimes(4);
  expect(businesses).toHaveLength(24);
});

it('checks shared source URLs while other search passes are still running', async () => {
  let finishOtherPasses;
  const otherPasses = new Promise((resolve) => { finishOtherPasses = resolve; });
  mocks.webSearch
    .mockResolvedValueOnce({ content: JSON.stringify({ businesses: [
      { name: 'First Shop', phone: '012 111 111', sourceUrl: 'https://directory.example.com/shops' },
      { name: 'Second Shop', phone: '012 222 222', sourceUrl: 'https://directory.example.com/shops' },
    ] }) })
    .mockImplementation(() => otherPasses);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const search = searchBusinessesOnWeb({ searchTerms: 'shops' });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  finishOtherPasses({ content: JSON.stringify({ businesses: [] }) });

  const businesses = await search;
  expect(businesses).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('deduplicates a business found by several passes and merges its public contacts', async () => {
  mocks.webSearch
    .mockResolvedValueOnce({ content: JSON.stringify({ businesses: [{ name: 'Same Cafe', phone: '012 345 678', sourceUrl: 'https://same-cafe.example.com' }] }) })
    .mockResolvedValueOnce({ content: JSON.stringify({ businesses: [{ name: 'Same Cafe', email: 'hello@same-cafe.example', sourceUrl: 'https://same-cafe.example.com' }] }) })
    .mockResolvedValueOnce({ content: JSON.stringify({ businesses: [] }) })
    .mockResolvedValueOnce({ content: JSON.stringify({ businesses: [] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses).toHaveLength(1);
  expect(businesses[0]).toMatchObject({ phone: '012 345 678', email: 'hello@same-cafe.example' });
});

it('deduplicates the same Cambodian phone written with an optional trunk zero', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Enso Café', phone: '+855 (0) 78 626 240', website: 'https://enso-cafe.example.com/', sourceUrl: 'https://enso-cafe.example.com/' },
    { name: 'Enso Café', phone: '+855 78 626 240', website: 'https://enso-cafe.example.com/', sourceUrl: 'https://enso-cafe.example.com/' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses).toHaveLength(1);
  expect(businesses[0].businessName).toBe('Enso Café');
});

it('keeps same-name businesses at different public sources separate', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Kafe', phone: '012 111 111', sourceUrl: 'https://kafe-one.example.com' },
    { name: 'Kafe', phone: '012 222 222', sourceUrl: 'https://kafe-two.example.com' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses).toHaveLength(2);
  expect(businesses.map(({ phone }) => phone)).toEqual(['012 111 111', '012 222 222']);
});

it('keeps distinct legacy pg Facebook Pages separate', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Kafe', phone: '012 111 111', sourceUrl: 'https://www.facebook.com/pg/kafe-one/' },
    { name: 'Kafe', phone: '012 222 222', sourceUrl: 'https://www.facebook.com/pg/kafe-two/' },
  ] }) });

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses.map(({ phone }) => phone)).toEqual(['012 111 111', '012 222 222']);
});

it('does not merge distinct Pages merely because a directory URL is shared', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Kafe', facebookPageUrl: 'https://www.facebook.com/kafe-one', sourceUrl: 'https://directory.example.com/cafes' },
    { name: 'Kafe', facebookPageUrl: 'https://www.facebook.com/kafe-two', sourceUrl: 'https://directory.example.com/cafes' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses.map((business) => business.facebookPageUrl)).toEqual([
    'https://www.facebook.com/kafe-one', 'https://www.facebook.com/kafe-two',
  ]);
});

it('does not combine same-name shops from one shared directory listing', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Kafe', phone: '012 111 111', sourceUrl: 'https://directory.example.com/cafes' },
    { name: 'Kafe', phone: '012 222 222', sourceUrl: 'https://directory.example.com/cafes' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'cafes' });

  expect(businesses.map(({ phone }) => phone)).toEqual(['012 111 111', '012 222 222']);
});

it('combines alternate names only when they identify the same Facebook Page', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'DJ Academy', phone: '012 111 111', facebookPageUrl: 'https://www.facebook.com/djacademy', sourceUrl: 'https://www.facebook.com/djacademy' },
    { name: 'AI DJ Academy', email: 'contact@djacademy.example', facebookPageUrl: 'https://www.facebook.com/djacademy', sourceUrl: 'https://www.facebook.com/djacademy' },
  ] }) });

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'DJ Academy' });

  expect(businesses).toEqual([expect.objectContaining({
    businessName: 'DJ Academy', phone: '012 111 111', email: 'contact@djacademy.example',
  })]);
});

it('recognizes mobile and desktop URLs for the same Facebook Page identity', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'DJ Academy', phone: '012 111 111', facebookPageUrl: 'https://www.facebook.com/djacademy/', sourceUrl: 'https://www.facebook.com/djacademy/' },
    { name: 'AI DJ Academy', email: 'contact@djacademy.example', facebookPageUrl: 'https://m.facebook.com/djacademy/?ref=share', sourceUrl: 'https://m.facebook.com/djacademy/' },
  ] }) });

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'DJ Academy' });

  expect(businesses).toHaveLength(1);
  expect(businesses[0]).toMatchObject({ phone: '012 111 111', email: 'contact@djacademy.example' });
});

it('keeps the user query and scan objective separate in every search pass', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [] }) });

  await searchBusinessesOnWeb({
    searchTerms: 'Phnom Penh dental clinics',
    searchObjective: 'Find organizations likely to need video marketing.',
  });

  for (const [request] of mocks.webSearch.mock.calls) {
    expect(request.prompt).toContain('exact request: "Phnom Penh dental clinics"');
    expect(request.prompt).toContain('SCAN OBJECTIVE: Find organizations likely to need video marketing.');
  }
});

it('grounds an own-business customer search in its saved introduction, page, and logo', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [] }) });
  const logoDataUrl = 'data:image/jpeg;base64,aGVsbG8=';

  await searchBusinessesOnWeb({
    searchTerms: 'customers of Kafe Dating',
    targetBusinessProfile: {
      businessName: 'Kafe Dating',
      businessDescription: 'Neighborhood coffee shop in Phnom Penh',
      facebookPageUrl: 'https://www.facebook.com/kafe.kh',
      logoDataUrl,
    },
  });

  for (const [request] of mocks.webSearch.mock.calls) {
    expect(request.imageDataUrl).toBe(logoDataUrl);
    expect(request.prompt).toContain('Neighborhood coffee shop in Phnom Penh');
    expect(request.prompt).toContain('https://www.facebook.com/kafe.kh');
    expect(request.prompt).toContain('A similar name or logo alone is insufficient');
  }
});

it('does not return the owner or its differently named Page as a customer lead', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'DJ Academy', sourceUrl: 'https://www.facebook.com/djacademy' },
    { name: 'AI Academy Cambodia', sourceUrl: 'https://www.facebook.com/djacademy' },
    { name: 'Local Training Buyer', sourceUrl: 'https://buyer.example.com' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({
    searchTerms: 'DJ Academy',
    targetBusinessProfile: {
      businessName: 'DJ Academy',
      businessDescription: 'AI skills training',
      facebookPageUrl: 'https://www.facebook.com/djacademy',
    },
  });

  expect(businesses.map(({ businessName }) => businessName)).toEqual(['Local Training Buyer']);
  expect(mocks.webSearch.mock.calls[0][0].prompt).toContain('not a customer lead itself');
});

it('does not exclude another company merely because both Facebook URLs use pg', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'DJ Academy', sourceUrl: 'https://www.facebook.com/pg/djacademy/' },
    { name: 'Other Academy', sourceUrl: 'https://www.facebook.com/pg/otheracademy/' },
  ] }) });

  const businesses = await searchBusinessesOnWeb({
    searchTerms: 'potential customers for DJ Academy',
    targetBusinessProfile: { businessName: 'DJ Academy', facebookPageUrl: 'https://www.facebook.com/pg/djacademy/' },
  });

  expect(businesses.map(({ businessName }) => businessName)).toEqual(['Other Academy']);
});

it('can retain the verified owner only as offering evidence when its introduction is missing', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'DJ Academy', businessType: 'AI skills training', sourceUrl: 'https://www.facebook.com/djacademy' },
  ] }) });

  const businesses = await searchBusinessesOnWeb({
    searchTerms: 'potential customers for DJ Academy',
    targetBusinessProfile: { businessName: 'DJ Academy', facebookPageUrl: 'https://www.facebook.com/djacademy' },
    includeTargetBusiness: true,
  });

  expect(businesses).toEqual([expect.objectContaining({ businessName: 'DJ Academy', businessType: 'AI skills training' })]);
  expect(mocks.webSearch.mock.calls[0][0].prompt).toContain('include its verified public listing and actual offering as grounding');
});

it('continues a profile-grounded search when the text model rejects images', async () => {
  mocks.webSearch.mockImplementation(({ imageDataUrl }) => imageDataUrl
    ? Promise.reject(new Error('image input unsupported'))
    : Promise.resolve({ content: JSON.stringify({ businesses: [] }) }));

  await searchBusinessesOnWeb({
    searchTerms: 'customers of Kafe',
    targetBusinessProfile: { businessName: 'Kafe', logoDataUrl: 'data:image/jpeg;base64,aGVsbG8=' },
  });

  expect(mocks.webSearch).toHaveBeenCalledTimes(8);
  expect(mocks.webSearch.mock.calls.filter(([request]) => !request.imageDataUrl)).toHaveLength(4);
});

it('asks every search pass for more than five matches when no smaller limit is supplied', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [] }) });

  await searchBusinessesOnWeb({
    searchTerms: 'Phnom Penh restaurants',
    targetCount: 15,
  });

  expect(mocks.webSearch).toHaveBeenCalledTimes(4);
  for (const [request] of mocks.webSearch.mock.calls) {
    expect(request.prompt).toContain('Return up to 15 distinct verified matches');
    expect(request.prompt).toContain('do not stop after the first five');
  }
});

it('returns only employers with verified dated hiring evidence when hiring is required', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [
        {
          name: 'Hiring Company',
          sourceUrl: 'https://hiring.example.com',
          recentActivities: [{ date: '2026-09-10', activity: 'Recruiting sales staff', jobTitle: 'Sales Executive', sourceUrl: 'https://hiring.example.com/jobs/sales' }],
        },
        { name: 'No Evidence Company', sourceUrl: 'https://no-evidence.example.com', recentActivities: [] },
      ],
    }),
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({
    searchTerms: 'companies hiring staff',
    requiredSignal: 'hiring',
    activityStartDate: '2026-08-16',
    activityEndDate: '2026-09-15',
  });

  expect(businesses).toHaveLength(1);
  expect(businesses[0].businessName).toBe('Hiring Company');
  expect(businesses[0].recentActivities[0].activity).toContain('Recruiting');
  expect(businesses[0].recentActivities[0].jobTitle).toBe('Sales Executive');
});

it('supports public tradespeople and job seekers grouped by exact work type', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [{
        name: 'Sokha Painting Service',
        entityKind: 'service_provider',
        serviceOrJobType: 'House painter',
        businessType: 'Painting service',
        phone: '012 345 678',
        sourceUrl: 'https://services.example.com/sokha-painting',
      }],
    }),
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

  const businesses = await searchBusinessesOnWeb({
    searchTerms: 'house painters Phnom Penh',
    entityScope: 'workers',
  });

  expect(mocks.webSearch.mock.calls[0][0].prompt).toContain('WORKER/TRADE SEARCH');
  expect(businesses[0]).toMatchObject({
    businessName: 'Sokha Painting Service',
    entityKind: 'service_provider',
    serviceOrJobType: 'House painter',
  });
});

it('rejects private, local, credentialed, and private-DNS URLs before fetching', async () => {
  vi.stubGlobal('fetch', vi.fn());

  for (const url of [
    'http://127.0.0.1/admin',
    'http://[::ffff:127.0.0.1]/admin',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost:3000',
    'https://user:password@example.com',
    'https://example.com:8443/private',
  ]) {
    expect(await urlIsReachable(url)).toBe(false);
  }

  mocks.lookup.mockResolvedValueOnce([{ address: '10.0.0.8', family: 4 }]);
  expect(await urlIsReachable('https://internal.example.com')).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('revalidates every redirect and blocks a public URL redirecting to a private host', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false,
    status: 302,
    headers: { get: (name) => (name === 'location' ? 'http://127.0.0.1/admin' : null) },
  })));

  expect(await urlIsReachable('https://public.example.com/start')).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps a business whose Facebook Page is its only source even when the page blocks server-side fetches', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [{
        name: 'Small Shop',
        businessType: 'Retail',
        sourceUrl: 'https://www.facebook.com/smallshop.kh',
      }],
    }),
  });
  // Facebook returning 403 to a server-side HEAD/GET is the real-world anti-bot
  // behavior this test guards against silently filtering out.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'small shops' });

  expect(businesses).toHaveLength(1);
  expect(businesses[0].businessName).toBe('Small Shop');
});

it('does not treat an opaque reel as a business Page or attach a conflicting Page', async () => {
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses: [
    { name: 'Unknown Cafe', sourceUrl: 'https://www.facebook.com/reel/123' },
    { name: 'Real Cafe', facebookPageUrl: 'https://www.facebook.com/another-cafe', sourceUrl: 'https://www.facebook.com/real-cafe' },
  ] }) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'local cafes' });

  expect(businesses).toEqual([expect.objectContaining({
    businessName: 'Real Cafe',
    sourceUrl: 'https://www.facebook.com/real-cafe',
    facebookPageUrl: '',
  })]);
});

it('still drops an ordinary website that fails its HTTP check', async () => {
  mocks.webSearch.mockResolvedValue({
    content: JSON.stringify({
      businesses: [{ name: 'Dead Site Co', sourceUrl: 'https://dead-site.example.com' }],
    }),
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));

  const businesses = await searchBusinessesOnWeb({ searchTerms: 'shops' });

  expect(businesses).toHaveLength(0);
});

it('caps and throttles business URL verification for oversized model responses', async () => {
  const businesses = Array.from({ length: 90 }, (_, index) => ({
    name: `Business ${index + 1}`,
    sourceUrl: `https://business-${index + 1}.example.com`,
  }));
  mocks.webSearch.mockResolvedValue({ content: JSON.stringify({ businesses }) });
  let activeRequests = 0;
  let peakRequests = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    activeRequests += 1;
    peakRequests = Math.max(peakRequests, activeRequests);
    await new Promise((resolve) => setTimeout(resolve, 1));
    activeRequests -= 1;
    return { ok: true, status: 200 };
  }));

  const result = await searchBusinessesOnWeb({ searchTerms: 'large category' });

  expect(result).toHaveLength(75);
  expect(fetch).toHaveBeenCalledTimes(75);
  expect(peakRequests).toBeLessThanOrEqual(8);
});
