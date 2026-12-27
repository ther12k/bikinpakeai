import assert from 'node:assert/strict'

// Runs against the Design and Deploy workspaces, including their modal mounts.
export async function exerciseDesignStarters(page) {
  const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
  const inline = page.locator('.browser-position .starter-site')
  const heading = (root, name) => root.getByRole('heading', { name, exact: typeof name === 'string' })
  const screens = page.locator('.screen-list')
  const galleryButton = button(page, /Design starters UMKM/)
  const card = (name) => page.getByRole('article').filter({ has: heading(page, name) })
  async function apply(name, action) {
    await galleryButton.click()
    await button(card(name), action).click()
  }

  await apply('UMKM catalog & ordering', 'Use this starter')
  await button(inline, 'Camilan').click()
  const chips = inline.getByRole('article').filter({ has: heading(page, 'Keripik Singkong Balado') })
  await button(chips, 'Detail').click()
  await heading(inline, 'Keripik Singkong Balado').waitFor()
  await button(inline, 'Tambah jumlah').click()

  await button(page, 'Expand preview').click()
  const dialog = page.getByRole('dialog')
  const expanded = dialog.locator('.starter-site')
  await button(expanded, /Tambah 2 ke keranjang/).click()
  await expanded.getByRole('group', { name: 'Jumlah Keripik Singkong Balado' }).waitFor()
  await expanded.getByLabel('Nama penerima').fill('Buyer sample')
  await button(dialog, 'Close dialog').click()
  assert.equal(await inline.getByLabel('Nama penerima').inputValue(), 'Buyer sample')
  await inline.getByLabel('No. WhatsApp').fill('081234567890')
  await button(inline, /Buat pesanan contoh/).click()
  await inline.getByRole('status').getByText('Pesanan contoh ORD-2402 diterima').waitFor()

  await button(inline, 'Katalog').click()
  assert.equal(await button(inline, 'Camilan').getAttribute('aria-pressed'), 'true')
  await button(chips, 'Keranjang').click()
  await button(inline.locator('.st-nav-links'), 'Keranjang (1)').click()
  await inline.getByLabel('Nama penerima').waitFor()
  assert.equal(await inline.getByText(/Pesanan contoh ORD-2402 diterima/).count(), 0)
  await button(inline, 'Lacak').click()
  await heading(inline, 'Lacak pesanan ORD-2402').waitFor()

  await apply('UMKM catalog & ordering', 'Add 5 screens')
  await button(inline.locator('.st-nav-links'), 'Keranjang').click()
  assert.match(await page.locator('.browser-position .browser-address').innerText(), /\/umkm-cart-2$/)
  await inline.getByText('Keranjang masih kosong').waitFor()
  await button(screens, 'Keranjang & Checkout').first().click()
  await inline.getByRole('group', { name: 'Jumlah Keripik Singkong Balado' }).waitFor()

  await page.locator('.stage-step').nth(5).click()
  const deploy = page.locator('.deploy-preview-bed')
  const deployPicker = deploy.getByLabel('Preview screen')
  const deployNav = deploy.locator('.st-nav-links')
  const coffee = deploy.getByRole('article').filter({ has: heading(page, 'Kopi Arabika Gayo 200g') })
  await button(coffee, 'Keranjang').click()
  await button(deployNav, 'Keranjang (1)').click()
  assert.equal(await deployPicker.inputValue(), 'umkm-cart')
  await deployPicker.selectOption('umkm-catalog-2')
  await button(deployNav, 'Keranjang').click()
  assert.equal(await deployPicker.inputValue(), 'umkm-cart-2')
  await deploy.getByText('Keranjang masih kosong').waitFor()
  await deployPicker.selectOption('umkm-cart')
  await button(page, 'Open deployment preview').click()
  const deployDialog = page.getByRole('dialog', { name: 'Deployment preview' })
  assert.equal(await deployDialog.getByLabel('Preview screen').inputValue(), 'umkm-cart')
  await deployDialog.getByRole('group', { name: 'Jumlah Kopi Arabika Gayo 200g' }).waitFor()
  await button(deployDialog, 'Tambah Kopi Arabika Gayo 200g').click()
  await button(deployDialog, 'Close dialog').click()
  await button(deployNav, 'Keranjang (2)').waitFor()
  await page.locator('.stage-step').nth(2).click()

  await apply('Booking & appointments', 'Add 5 screens')
  await button(inline, 'Pilih jadwal').click()
  await button(inline, 'Pilih jam 09.00').click()
  await button(inline, /Lanjut konfirmasi/).click()
  const confirmBooking = async () => {
    await inline.getByLabel('Nama', { exact: true }).fill('Booking sample')
    await inline.getByLabel('No. WhatsApp').fill('081234567890')
    await button(inline, 'Konfirmasi booking contoh').click()
  }
  await confirmBooking()
  await inline.getByText('Booking contoh BK-1044 terkonfirmasi').waitFor()
  await button(inline, 'Pilih jadwal').click()
  assert.equal(await button(inline, 'Pilih jam dulu untuk lanjut').isDisabled(), true)
  await button(inline, 'Pilih jam 11.00').click()
  await button(inline, /Lanjut konfirmasi/).click()
  await button(inline, 'Konfirmasi booking contoh').waitFor()
  assert.equal(await inline.getByText('Booking contoh BK-1044 terkonfirmasi').count(), 0)
  await confirmBooking()
  await inline.getByText('Booking contoh BK-1045 terkonfirmasi').waitFor()
  await button(inline, 'Lihat booking saya').click()
  const newBooking = inline.getByRole('listitem').filter({ hasText: 'BK-1045' })
  await button(newBooking, 'Batalkan').click()
  await newBooking.getByText('Dibatalkan').waitFor()
  await button(screens, 'Konfirmasi Booking').click()
  await inline.getByText('Jadwal belum dipilih').waitFor()
  assert.equal(await inline.getByText('Booking contoh BK-1045 terkonfirmasi').count(), 0)

  await apply('Internal CRUD dashboard', 'Add 5 screens')
  const overview = inline.getByRole('article').filter({ hasText: 'Status Baru' })
  await button(overview, 'Lihat records').click()
  await heading(inline, 'Data records').waitFor()
  assert.equal(await inline.getByLabel('Status', { exact: true }).inputValue(), 'Baru')
  assert.equal(await inline.getByRole('row').count(), 3, 'header and two matching records')
  await button(inline, 'Perpanjangan lisensi software').click()
  const note = inline.getByLabel('Catatan internal (contoh)')
  await note.fill('Note for Bella only')
  await button(inline, 'Simpan catatan').click()
  await inline.getByText('Catatan contoh tersimpan di sesi ini').waitFor()
  await button(inline, 'REQ-105').click()
  assert.equal(await note.inputValue(), '')
  await note.fill('Draft for Eka')
  await button(inline, '← Kembali ke records').click()
  await button(inline, 'Perpanjangan lisensi software').click()
  assert.equal(await note.inputValue(), 'Note for Bella only')
  await inline.getByText('Catatan contoh tersimpan di sesi ini').waitFor()
  await button(inline, 'REQ-105').click()
  assert.equal(await note.inputValue(), 'Draft for Eka')
  assert.equal(await inline.getByText('Catatan contoh tersimpan di sesi ini').count(), 0)

  await button(inline, '← Kembali ke records').click()
  await inline.getByLabel('Status', { exact: true }).selectOption('Selesai')
  await inline.getByLabel('Kategori', { exact: true }).selectOption('HR')
  await inline.getByLabel('Cari records').fill('onboarding')
  await button(inline, 'Tambah record').click()
  await inline.getByLabel('Judul record').fill('Review starter prototype')
  await inline.getByLabel('Pemilik').fill('Owner sample')
  await button(inline, 'Simpan record contoh').click()
  await inline.getByText('Record contoh REQ-107 ditambahkan').waitFor()
  await button(inline, 'Lihat records').click()
  await inline.getByRole('row').filter({ hasText: 'REQ-107' }).getByText('Review starter prototype').waitFor()
  await button(inline, 'Tambah record').click()
  assert.equal(await inline.getByLabel('Judul record').inputValue(), '')
  assert.equal(await inline.getByText('Record contoh REQ-107 ditambahkan').count(), 0)

  await page.locator('.stage-step').nth(5).click()
  await deployPicker.selectOption('crud-add')
  await deploy.getByLabel('Judul record').fill('Deploy preview record')
  await deploy.getByLabel('Pemilik').fill('Owner sample')
  await button(deploy, 'Simpan record contoh').click()
  const receipt = 'Record contoh REQ-107 ditambahkan'
  await deploy.getByText(receipt).waitFor()
  await button(page, 'Open deployment preview').click()
  await deployDialog.getByText(receipt).waitFor()
  await deployDialog.getByLabel('Preview screen').selectOption('crud-records')
  await deployDialog.getByRole('row').filter({ hasText: 'REQ-107' }).getByText('Deploy preview record').waitFor()
  await deployDialog.getByLabel('Preview screen').selectOption('crud-add')
  assert.equal(await deployDialog.getByLabel('Judul record').inputValue(), '')
  await button(deployDialog, 'Close dialog').click()
  assert.equal(await deploy.getByLabel('Judul record').inputValue(), '')
  assert.equal(await deploy.getByText(receipt).count(), 0)
  await page.locator('.stage-step').nth(2).click()

  await apply('UMKM catalog & ordering', 'Replace existing screens…')
  const warning = card('UMKM catalog & ordering').getByRole('alert')
  assert.match(await warning.innerText(), /accent color, typography, and headline/)
  await button(warning, 'Keep my screens').click()
  assert.equal(await screens.getByRole('button').count(), 20)
  await button(card('UMKM catalog & ordering'), 'Replace existing screens…').click()
  await button(warning, 'Yes, replace screens').click()
  assert.equal(await screens.getByRole('button').count(), 5)
  await button(inline.locator('.st-nav-links'), 'Keranjang').click()
  await inline.getByText('Keranjang masih kosong').waitFor()
}

// Import through the app, not by bypassing snapshot validation and storage.
export async function exercisePartialStarterImport(page) {
  const name = 'Partial UMKM snapshot'
  const definition = [
    ['catalog', 'Katalog Produk', 'home'], ['product', 'Detail Produk', 'detail'],
    ['cart', 'Keranjang & Checkout', 'custom'], ['tracking', 'Lacak Pesanan', 'success'],
    ['seller', 'Pesanan Masuk (Penjual)', 'admin'],
  ]
  const screens = ['', '-2'].flatMap((suffix) => definition.map(([variant, label, kind]) => ({
    id: `umkm-${variant}${suffix}`, name: label, kind, starter: 'umkm', variant,
  }))).filter((screen) => screen.id !== 'umkm-catalog-2')
  const design = { accent: '#487c68', typography: 'Modern', headline: '' }
  const state = {
    'schema-version': 1, 'stage-v2': 2, 'approved-v2': [],
    'product-plan': { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
    'task-board': [], 'task-plan-version': '', 'plan-stage-review': [],
    screens, screen: 'umkm-catalog', design, branches: ['main'], branch: 'main',
    'branch-snapshots': { main: { screens, settings: design } },
    notes: [], tasks: [], tests: [], 'test-fix': false,
    environment: 'Production', releases: [], preflight: Array(5).fill(false), published: false,
  }
  const snapshot = {
    app: 'bikinpakeai', schemaVersion: 1, exportedAt: '2026-12-27T00:00:00.000Z',
    project: { name, template: 'blank' },
    state: Object.fromEntries(Object.entries(state).map(([key, value]) => [`${key}-${name}`, value])),
  }
  await page.getByLabel('Import project JSON file').setInputFiles({
    name: 'partial.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(snapshot)),
  })
  const canvas = page.locator('.browser-position .starter-site')
  await canvas.getByRole('heading', { name: 'Kopi Arabika Gayo 200g' }).waitFor()
  const nav = canvas.locator('.st-nav-links')
  const productCard = canvas.getByRole('article').filter({ hasText: 'Kopi Arabika Gayo 200g' })
  await productCard.getByRole('button', { name: 'Keranjang', exact: true }).click()
  await nav.getByRole('button', { name: 'Keranjang (1)', exact: true }).click()
  const address = page.locator('.browser-position .browser-address')
  assert.match(await address.innerText(), /\/umkm-cart$/)
  await page.locator('.screen-list').getByRole('button', { name: 'Detail Produk', exact: true }).nth(1).click()
  assert.equal(await nav.getByRole('button', { name: 'Keranjang (1)', exact: true }).count(), 0)
  const cart = nav.getByRole('button', { name: 'Keranjang', exact: true })
  if (await cart.isEnabled()) await cart.click()
  assert.match(await address.innerText(), /\/umkm-product-2$/)

  await page.getByRole('button', { name: /Design starters UMKM/ }).click()
  await page.getByRole('article').filter({ hasText: 'UMKM catalog & ordering' })
    .getByRole('button', { name: 'Add 5 screens', exact: true }).click()
  const screenItems = page.locator('.screen-list .screen-item')
  assert.equal(await screenItems.count(), screens.length + definition.length)
  assert.equal(await screenItems.nth(screens.length).evaluate((screen) => screen.classList.contains('selected')), true)
  const snack = canvas.getByRole('article').filter({ hasText: 'Keripik Singkong Balado' })
  await snack.getByRole('button', { name: 'Detail', exact: true }).click()
  assert.match(await address.innerText(), /\/umkm-product-3$/)
  await canvas.getByRole('heading', { name: 'Keripik Singkong Balado' }).waitFor()
  await canvas.getByRole('button', { name: /Tambah 1 ke keranjang/ }).click()
  assert.match(await address.innerText(), /\/umkm-cart-3$/)
  await canvas.getByRole('group', { name: 'Jumlah Keripik Singkong Balado' }).waitFor()
  await page.locator('.screen-list').getByRole('button', { name: 'Detail Produk', exact: true }).nth(1).click()
  assert.equal(await nav.getByRole('button', { name: 'Keranjang (1)', exact: true }).count(), 0)
  if (await cart.isEnabled()) await cart.click()
  assert.match(await address.innerText(), /\/umkm-product-2$/)
}
