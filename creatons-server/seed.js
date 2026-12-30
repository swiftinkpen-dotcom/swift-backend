import { check, date, day, email, now, passwordHash } from './utils.js'
import { rootId } from './auth.js'

export function defaults(demo) {
  return {
    id: 'system',
    pricing: {
      name: 'Basic',
      slabs: [
        { max: 10, price: 2000 },
        { max: 30, price: 3500 },
        { max: 50, price: 5000 },
      ],
      extra: 75,
      onboarding: 5000,
      largeOnboarding: 5000,
      tax: 0,
      grace: 7,
      frequency: 'Monthly',
      yearlyDiscount: 0,
      trial: 14,
    },
    plans: [
      { name: 'Starter', capacity: 10, share: 80, deposit: 10000 },
      { name: 'Growth', capacity: 25, share: 70, deposit: 25000 },
      { name: 'Enterprise', capacity: 50, share: 60, deposit: 50000 },
    ],
    payment: {
      invoicePrefix: 'PAY',
      receiptPrefix: 'CR-RC',
      upi: demo ? 'creatons@demo' : '',
      holder: 'Creatons HR Capital',
      bank: '',
      account: '',
      ifsc: '',
      instructions: demo
        ? 'Demo only. Do not send funds.'
        : 'Include the payment reference with your transfer.',
    },
    discount: { percent: 50, hours: 48, appliesTo: 'Onboarding', days: 7 },
    referral: { percent: 8, minimum: 0, maximum: 100, days: 365, accumulate: true },
    mfa: { enabled: false, googleAuthenticator: true, issuer: 'Creatons' },
    agreement: {
      version: '1.0',
      terms: `The partnership runs for one year and may be renewed by mutual agreement.
Verified receipts are shared at the agreed rates for each service. Settlements are reviewed monthly.
The refundable security deposit is held separately from earnings. Refunds are made after termination, subject to clearance of dues and outstanding claims.
Client records belong to the client. Creatons supplies the platform and the partner provides first-line customer support.
The partner may use approved branding only during the agreement and must protect all client information.
Either party may terminate by giving 30 days’ notice. A breach may result in immediate suspension.
Submit a written deposit refund request with verified banking details for review and settlement.`,
    },
  }
}

const cities = [
  ['Erode', 'Erode', 'Tamil Nadu', '638011'],
  ['Chennai', 'Chennai', 'Tamil Nadu', '600001'],
  ['Salem', 'Salem', 'Tamil Nadu', '636001'],
  ['Bengaluru', 'Bengaluru Urban', 'Karnataka', '560001'],
  ['Coimbatore', 'Coimbatore', 'Tamil Nadu', '641001'],
  ['Tiruppur', 'Tiruppur', 'Tamil Nadu', '641601'],
  ['Pune', 'Pune', 'Maharashtra', '411001'],
  ['Kochi', 'Ernakulam', 'Kerala', '682001'],
  ['Hyderabad', 'Hyderabad', 'Telangana', '500001'],
  ['Mumbai', 'Mumbai City', 'Maharashtra', '400001'],
  ['Madurai', 'Madurai', 'Tamil Nadu', '625001'],
  ['Erode', 'Erode', 'Tamil Nadu', '638001'],
]
const prefixes =
  'Kaveri,Anand,Sri Venkateswara,Lotus,Aruna,Vignesh,Sumathi,Surya,Evergreen,Vetri,Paramount,Oceanic,Tulsi,Prakash,Horizon,Indigo,Emerald,Nova,Sakthi,Greenfield,Ganga,Saravana,Vasanth,Apex,Senthil,Lakshmi,Royal,Silverline,Radha,Vaishnavi,Mercury,Shree Balaji,Pranav,Heritage,Sapphire,Trinity,Ramco,Delta,Mani,Kannan,Orbit,Arun,Marigold,Nilgiri,Deccan,Avani,Nandhini,Akash,Sunrise,Pristine'.split(
    ',',
  )
const sectors =
  'Textiles,Industries,Engineering,Agro Foods,Technologies,Logistics,Auto Components,Cotton Mills,Exports,Healthcare,Pharmaceuticals,Polymers,Spinning Mills,Foods,Foundries,Consulting,Trading,Enterprises,Digital Services,Packaging,Transport,Garments,Electricals,Construction,Manufacturing'.split(
    ',',
  )
const people =
  'Anita Rao,Ravi Menon,Divya Kumar,Sanjay Patel,Meera Iyer,Vinay Sharma,Farah Khan,Anjali Nair,Shruti Singh,Karthik Raj,Deepa Krishnan,Priya Das,Rakesh Shah'.split(
    ',',
  )
const ago = (days, minutes = 0) => new Date(Date.now() - days * day - minutes * 60000).toISOString()
const mobile = (i) => String(9000000000 + i)
const location = (i) => {
  const [city, district, state, pin] = cities[i % cities.length]
  return { city, district, state, pin }
}
function demoProof(store, payment, index) {
  // Deliberately marked as a sample. No real bank or transaction is represented.
  const id = 'demo-proof-' + index
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
    <rect width="480" height="300" rx="14" fill="#f8f3f5"/>
    <g font-family="sans-serif" fill="#500d2d" text-anchor="middle">
      <text x="240" y="50" font-size="18">SAMPLE PAYMENT PROOF</text>
      <text x="240" y="118" font-size="39" font-weight="bold">INR ${payment.amount.toLocaleString('en-IN')}</text>
      <text x="240" y="160" font-size="20">${payment.date}</text>
      <text x="240" y="205" font-size="20">UTR ${payment.utr}</text>
      <text x="240" y="266" font-size="14">DEMONSTRATION ONLY · NO FUNDS TRANSFERRED</text>
    </g></svg>`
  store
    .query('INSERT INTO files VALUES (?,?,?,?,?,?)')
    .run(id, rootId, id + '.svg', 'image/svg+xml', Buffer.from(svg), now())
  return { id, name: id + '.svg', url: '/api/file/' + id }
}

function seedDemoAuthLogs(s) {
  const entries = [
    {
      title: 'Sign-in failed',
      actor: 'External Visitor',
      createdAt: ago(3, 140),
      message: 'unknown.user@example.com · Email or password is incorrect.',
      meta: {
        ip: '103.212.144.82',
        location: 'Chennai, Tamil Nadu, India',
        mac: 'Browser-restricted (remote IP)',
        macNote: 'Demo remote session sample',
        browser: 'Mozilla Firefox 132.0',
        os: 'Linux',
        deviceType: 'Desktop',
        screen: '1366x768',
        timezone: 'Asia/Kolkata',
        email: 'unknown.user@example.com',
        role: 'Unknown',
        outcome: 'Failed',
        method: 'Password',
        reason: 'Email or password is incorrect.',
      },
    },
    {
      title: 'Signed in',
      actor: 'Anita Rao',
      adminId: 'ADM-0001',
      createdAt: ago(2, 420),
      message: 'admin0@example.com · 157.49.18.210 (Bengaluru, Karnataka, India)',
      meta: {
        ip: '157.49.18.210',
        location: 'Bengaluru, Karnataka, India',
        mac: 'Browser-restricted (remote IP)',
        macNote: 'Demo remote session sample',
        browser: 'Google Chrome 131.0',
        os: 'macOS 14.6',
        deviceType: 'Desktop',
        screen: '1728x1117',
        timezone: 'Asia/Kolkata',
        cpuCores: 10,
        memoryGb: 16,
        email: 'admin0@example.com',
        role: 'Finance Admin',
        outcome: 'Success',
        method: 'Password',
        sessionPrefix: 'demo-f419',
      },
    },
    {
      title: 'Signed out',
      actor: 'Anita Rao',
      adminId: 'ADM-0001',
      createdAt: ago(2, 185),
      message: 'admin0@example.com · 157.49.18.210 (Bengaluru, Karnataka, India)',
      meta: {
        ip: '157.49.18.210',
        location: 'Bengaluru, Karnataka, India',
        mac: 'Browser-restricted (remote IP)',
        browser: 'Google Chrome 131.0',
        os: 'macOS 14.6',
        deviceType: 'Desktop',
        timezone: 'Asia/Kolkata',
        email: 'admin0@example.com',
        role: 'Finance Admin',
        outcome: 'Signed Out',
        method: 'Session Logout',
        sessionPrefix: 'demo-f419',
      },
    },
    {
      title: 'Two-factor verification required',
      actor: 'Super Admin',
      adminId: rootId,
      createdAt: ago(1, 310),
      message: 'superadmin@creatons.in · Authenticator challenge issued',
      meta: {
        ip: '49.205.84.19',
        location: 'Erode, Tamil Nadu, India',
        mac: 'Browser-restricted (remote IP)',
        browser: 'Microsoft Edge 131.0',
        os: 'Windows 10 / 11',
        deviceType: 'Desktop',
        screen: '1920x1080',
        timezone: 'Asia/Kolkata',
        cpuCores: 8,
        memoryGb: 16,
        email: 'superadmin@creatons.in',
        role: 'Super Admin',
        outcome: '2FA Challenge',
        method: 'Google Authenticator',
      },
    },
    {
      title: 'Signed in',
      actor: 'Super Admin',
      adminId: rootId,
      createdAt: ago(1, 308),
      message: 'superadmin@creatons.in · 49.205.84.19 (Erode, Tamil Nadu, India)',
      meta: {
        ip: '49.205.84.19',
        location: 'Erode, Tamil Nadu, India',
        mac: 'Browser-restricted (remote IP)',
        browser: 'Microsoft Edge 131.0',
        os: 'Windows 10 / 11',
        deviceType: 'Desktop',
        screen: '1920x1080',
        timezone: 'Asia/Kolkata',
        cpuCores: 8,
        memoryGb: 16,
        email: 'superadmin@creatons.in',
        role: 'Super Admin',
        outcome: 'Success',
        method: 'Password + Google Authenticator',
        sessionPrefix: 'demo-a801',
      },
    },
    {
      title: 'Signed in',
      actor: 'Ravi Menon',
      adminId: 'ADM-0002',
      createdAt: ago(0, 240),
      message: 'admin1@example.com · 122.174.66.12 (Coimbatore, Tamil Nadu, India)',
      meta: {
        ip: '122.174.66.12',
        location: 'Coimbatore, Tamil Nadu, India',
        mac: 'Browser-restricted (remote IP)',
        browser: 'Apple Safari 18.0',
        os: 'iOS',
        deviceType: 'Mobile',
        screen: '390x844',
        timezone: 'Asia/Kolkata',
        email: 'admin1@example.com',
        role: 'Compliance Admin',
        outcome: 'Success',
        method: 'Password',
        sessionPrefix: 'demo-c294',
      },
    },
  ]
  for (const item of entries) {
    s.logs.put({
      id: s.next('LOG-'),
      category: 'auth',
      ...item,
    })
  }
}

function demoRows(s, settings) {
  const companies = [],
    slots = [],
    bills = [],
    partners = []
  let random = 471137
  const rand = (n) => {
    random = (random * 16807) % 2147483647
    return Math.floor((random / 2147483647) * n)
  }
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = rand(i + 1)
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }
  function pay({ companyId, partnerId, status = 'Verified', type, expected, share = 0, days = 0, due = 0 }) {
    const verified = status === 'Verified',
      submitted = verified || status === 'Pending'
    const id = s.next('PAY-', 6),
      i = Number(id.slice(4))
    const dt = ago(days)
    const p = {
      id,
      companyId,
      partnerId,
      type,
      expected,
      status,
      due: date(due),
      createdAt: dt,
      date: date(-days),
      amount: submitted ? expected : 0,
      utr: submitted ? String(427616273110 + i) : '',
      mode: submitted ? 'UPI' : '',
      discount: 0,
      partnerShare: verified ? Math.round((expected * share) / 100) : 0,
      creatonsShare: verified && type !== 'Deposit' ? expected - Math.round((expected * share) / 100) : 0,
      receipt: verified ? s.next('CR-RC-', 6) : '',
      verifiedAt: verified ? dt : '',
    }
    if (status === 'Pending') p.proof = demoProof(s, p, i)
    s.payments.put(p)
    if (verified && (share || type === 'Deposit'))
      s.transactions.put({
        id: s.next('TX-', 6),
        partnerId: partnerId || companies.find((c) => c.id === companyId).partnerId,
        paymentId: id,
        type: share ? 'Earning' : 'Deposit',
        amount: share ? p.partnerShare : expected,
        status: 'Completed',
        createdAt: dt,
      })
    bills.push(p)
    return p
  }
  for (let i = 0; i < 50; i++) {
    const { name: plan, ...rules } = settings.plans[i % 3]
    const status = i === 48 ? 'Pending' : i === 28 ? 'Suspended' : i === 19 || i === 13 ? 'Hold' : 'Active'
    const name =
      prefixes[i] +
      [' HR Solutions', ' People Services', ' Workforce', ' Consulting', ' Associates', ' HR Partners'][i % 6]
    const createdAt = ago(status === 'Pending' ? 2 : 780 - i)
    const p = s.partners.put({
      id: s.next('CR-WL-'),
      reference: 'WL-' + String(i + 1).padStart(4, '0'),
      status,
      name,
      brand: name,
      plan,
      ...rules,
      ...location(i),
      createdAt,
      mobile: mobile(i + 100),
      email: 'partner' + i + '@example.com',
      contact: people[i % people.length],
      restrictions: status === 'Hold' ? ['registrations', 'settlements'] : [],
      agreement: {
        version: '1.0',
        text: settings.agreement.terms,
        actor: 'Arjun Mehta',
        signedAt: createdAt,
        accepted: [true, true, true, true],
      },
    })
    partners.push(p)
    if (status !== 'Pending')
      slots.push(
        ...Array(Math.min(rules.capacity, Math.round(rules.capacity * (0.28 + rand(70) / 100)))).fill(p),
      )
    pay({
      partnerId: p.id,
      type: 'Deposit',
      expected: p.deposit,
      status: status === 'Pending' ? 'Unpaid' : 'Verified',
      days: status === 'Pending' ? 2 : 780 - i,
      due: status === 'Pending' ? 5 : -779 + i,
    })
  }
  shuffle(slots)
  const ages = shuffle(
    Array.from({ length: 1250 }, (_, i) =>
      i < 16 ? rand(6) : i < 138 ? 7 + rand(24) : i < 800 ? 31 + rand(309) : 340 + rand(322),
    ),
  )
  const statuses = shuffle([
    ...Array(1064).fill('Active'),
    ...Array(88).fill('Inactive'),
    ...Array(50).fill('Suspended'),
    ...Array(36).fill('Locked'),
    ...Array(8).fill('Pending'),
    ...Array(4).fill('Trial'),
  ])
  for (let i = 0; i < 1250; i++) {
    const j = (i * 151) % 1250
    const name = prefixes[j % 50] + ' ' + sectors[Math.floor(j / 50)]
    const p = slots[i],
      employees = 6 + rand(40) + (i % 9 === 0 ? rand(125) : 0),
      status = statuses[i]
    const price = employees <= 10 ? 2000 : employees <= 30 ? 3500 : 5000 + Math.max(0, employees - 50) * 75
    const age = ['Pending', 'Trial'].includes(status) ? rand(5) : ages[i]
    const expired = status === 'Locked' || status === 'Inactive'
    const c = s.companies.put({
      id: s.next('CR-C', 3),
      name,
      tradeName: name,
      employees,
      partnerId: p?.id || '',
      package: 'Basic',
      price,
      frequency: 'Monthly',
      expiry: date(expired ? -8 - rand(45) : status === 'Trial' ? 7 : 1 + rand(351)),
      status,
      lockedForPayment: status === 'Locked',
      type: i % 5 === 0 ? 'Factory' : 'Private Limited',
      industry: i % 5 === 0 ? 'Manufacturing' : 'Professional Services',
      source: p ? 'White-Label Partner' : 'Direct',
      email: 'company' + i + '@example.com',
      mobile: mobile(i + 200),
      contact: people[i % people.length],
      ...location(i),
      referralCode: s.next('CR-REF-', 5),
      referredBy: i > 10 && i % 14 === 0 ? companies[rand(10)].referralCode : '',
      createdAt: ago(age, rand(70)),
      setup: {},
    })
    companies.push(c)
  }
  for (let agoMonths = 12; agoMonths >= 0; agoMonths--) {
    const today = new Date(date())
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - agoMonths + 1, 0))
    const count = [270, 208, 233, 181, 150, 165, 123, 105, 92, 107, 76, 57, 47][agoMonths]
    const length = agoMonths ? end.getUTCDate() : today.getUTCDate()
    const eligible = shuffle(
      companies.filter(
        (c) =>
          c.createdAt.slice(0, 7) <= end.toISOString().slice(0, 7) &&
          !['Pending', 'Trial'].includes(c.status),
      ),
    )
    for (const c of eligible.slice(0, count)) {
      const when = new Date(end)
      when.setUTCDate(rand(length) + 1)
      const days = Math.max(
        0,
        Math.min(Math.floor((Date.now() - Date.parse(c.createdAt)) / day), (today - when) / day),
      )
      const share = partners.find((p) => p.id === c.partnerId)?.share || 0
      pay({
        companyId: c.id,
        type: date(-days).slice(0, 7) === c.createdAt.slice(0, 7) ? 'Subscription' : 'Renewal',
        expected: c.price,
        days,
        due: -days,
        share,
      })
    }
  }
  for (const c of companies.filter((c) => c.referredBy)) {
    const referrer = companies.find((k) => k.referralCode === c.referredBy)
    const p = bills.find((b) => b.companyId === c.id)
    s.referrals.put({
      id: s.next('REF-'),
      companyId: referrer.id,
      referredId: c.id,
      percent: 8,
      amount: p ? Math.round(referrer.price * 0.08) : 0,
      status: p ? (rand(4) === 0 ? 'Redeemed' : 'Earned') : 'Pending',
      createdAt: c.createdAt,
    })
  }
  const owed = companies.filter((c) => ['Locked', 'Pending'].includes(c.status))
  owed.push(...shuffle(companies.filter((c) => c.status === 'Active')).slice(0, 125 - owed.length))
  for (const c of owed)
    pay({
      companyId: c.id,
      type: c.status === 'Pending' ? 'Subscription' : 'Renewal',
      expected: c.price,
      status: 'Unpaid',
      days: 10 + rand(40),
      due: c.status === 'Locked' ? -10 - rand(20) : 4 - rand(14),
    })
  for (const c of companies.filter((c) => c.status === 'Active' && !owed.includes(c)).slice(0, 68))
    pay({
      companyId: c.id,
      type: 'Renewal',
      expected: c.price,
      status: 'Unbilled',
      days: 0,
      due: 1 + rand(30),
    })
  const pending = companies.filter((c) => c.status === 'Active' && !owed.includes(c)).slice(68, 80)
  for (const c of pending)
    pay({ companyId: c.id, type: 'Renewal', expected: c.price, status: 'Pending', days: rand(3), due: 5 })
  for (const c of companies.slice(0, 150)) {
    const name =
      c.type === 'Factory'
        ? 'Factory Licence'
        : ['GST Registration', 'Fire Safety Certificate', 'Pollution Certificate'][rand(3)]
    s.documents.put({
      id: s.next('DOC-'),
      companyId: c.id,
      name,
      number: 'TN-' + (29150 + rand(70000)),
      expiry: date(rand(260) - 5),
      status: rand(12) === 0 ? 'Pending' : 'Verified',
      applicability: 'Available',
      versions: [],
      reminders: [90, 60, 30, 15, 7],
      createdAt: c.createdAt,
    })
  }
  for (const p of partners.slice(0, 10)) {
    const total = s.transactions
      .list('WHERE partnerId=?', p.id)
      .filter((t) => t.type === 'Earning')
      .reduce((v, t) => v + t.amount, 0)
    if (total > 1000)
      s.transactions.put({
        id: s.next('TX-', 6),
        partnerId: p.id,
        type: 'Settlement',
        status: p === partners[0] ? 'Pending' : 'Completed',
        amount: Math.floor(total / 2),
        createdAt: ago(1),
        utr: p === partners[0] ? '' : String(39534834889 + total + Number(p.id.slice(6))),
      })
  }
  const proof = bills.at(-1)
  const a = companies.find((c) => c.id === proof.companyId)
  const b = companies.find((c) => c.status === 'Locked')
  const d = s.documents
    .list()
    .find((d) => d.name === 'Factory Licence' && d.expiry >= date() && d.expiry <= date(30))
  const partner = partners[48]
  const reminders = [
    ['Security', 'Permissions reviewed', 'Administrator permissions were reviewed.', 'low', {}],
    ['Referrals', 'Referral credited', 'A verified registration earned an 8% renewal discount.', 'low', {}],
    ['Renewals', 'Renewals approaching', 'Review company subscriptions due within seven days.', 'medium', {}],
    [
      'White Labels',
      'Partner registration pending',
      partner.name + ' is awaiting deposit payment.',
      'medium',
      { partnerId: partner.id },
    ],
    ['Companies', 'Account locked', b.name + ' has an overdue renewal.', 'high', { companyId: b.id }],
    [
      'Compliance',
      'Factory licence expiring',
      d
        ? s.companies.get(d.companyId).name + ' has a licence due for renewal.'
        : 'Review upcoming factory licences.',
      'medium',
      { companyId: d?.companyId },
    ],
    [
      'Payments',
      'Payment awaiting verification',
      a.name + ' submitted ₹' + proof.amount.toLocaleString('en-IN') + '.',
      'high',
      { companyId: a.id, paymentId: proof.id },
    ],
  ]
  seedDemoAuthLogs(s)
  reminders.forEach(([category, title, message, priority, ids], i) => {
    const createdAt = ago(0, [1700, 920, 600, 195, 65, 20, 5][i])
    s.notifications.put({
      id: s.next('NOT-'),
      title,
      message,
      priority,
      category,
      read: i < 2,
      archived: false,
      createdAt,
      ...ids,
    })
    s.logs.put({
      id: s.next('LOG-'),
      title,
      message,
      actor: i === 0 ? 'Arjun Mehta' : 'System',
      createdAt,
      ...ids,
    })
  })
  s.offers.put({
    id: s.next('OFF-'),
    name: 'Early payment',
    percent: 50,
    hours: 48,
    appliesTo: 'Onboarding',
    status: 'Active',
    createdAt: ago(60),
  })
  for (const [i, role] of ['Finance Admin', 'Compliance Admin', 'Sales Admin'].entries()) {
    const permissions = [
      { payments: ['view', 'edit', 'create', 'approve'], revenue: ['view', 'export'] },
      { compliance: ['view', 'edit', 'create', 'approve'] },
      { companies: ['view', 'edit', 'create'] },
    ][i]
    s.admins.put({
      id: s.next('ADM-'),
      name: people[i],
      role,
      permissions,
      email: 'admin' + i + '@example.com',
      mobile: mobile(i),
      status: 'Active',
      createdAt: ago(25 + i),
    })
  }
}

export function initialize(s, demo, env = process.env) {
  const mode = demo ? 'demo' : 'live'
  const previous = s.query("SELECT value FROM metadata WHERE key='mode'").get()
  const defaultDemoEmail = 'superadmin@creatons.in'
  const defaultDemoPassword = env.ADMIN_PASSWORD || 'Creatons@2027'
  if (previous) {
    check(
      previous.value === mode,
      'The database mode does not match this instance. Choose a separate database for live operation.',
    )
    if (demo) {
      const existingRoot = s.admins.get(rootId)
      const targetEmail = env.ADMIN_EMAIL ? email(env.ADMIN_EMAIL) : defaultDemoEmail
      if (existingRoot && existingRoot.email === 'admin@example.com' && targetEmail !== 'admin@example.com') {
        s.admins.put({ ...existingRoot, email: targetEmail })
      }
      const existingCred = s.query('SELECT password FROM credentials WHERE userId=?').get(rootId)
      if (!existingCred?.password) {
        s.query(
          'INSERT INTO credentials(userId,password) VALUES (?,?) ON CONFLICT(userId) DO UPDATE SET password=excluded.password',
        ).run(rootId, passwordHash(defaultDemoPassword))
      }
      const hasAuthLogs = s.logs.list().some((l) => l.category === 'auth')
      if (!hasAuthLogs) seedDemoAuthLogs(s)
    }
    return
  }
  s.transaction(() => {
    s.query("INSERT INTO metadata VALUES ('mode',?)").run(mode)
    const settings = s.settings.put(defaults(demo))
    const emailAddress = demo ? (env.ADMIN_EMAIL ? email(env.ADMIN_EMAIL) : defaultDemoEmail) : email(env.ADMIN_EMAIL)
    s.admins.put({
      id: rootId,
      name: demo ? env.ADMIN_NAME || 'Super Admin' : env.ADMIN_NAME || 'Super Admin',
      email: emailAddress,
      role: 'Super Admin',
      permissions: {},
      status: 'Active',
      createdAt: now(),
    })
    if (demo) {
      s.query('INSERT INTO credentials(userId,password) VALUES (?,?)').run(
        rootId,
        passwordHash(defaultDemoPassword),
      )
      demoRows(s, settings)
    } else {
      check(
        env.ADMIN_PASSWORD?.trim().length >= 12 && env.ADMIN_PASSWORD.length <= 256,
        'Configure a 12–256 character ADMIN_PASSWORD for first use.',
      )
      s.query('INSERT INTO credentials(userId,password) VALUES (?,?)').run(
        rootId,
        passwordHash(env.ADMIN_PASSWORD),
      )
    }
  })
}
