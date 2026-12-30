import ExcelJS from "exceljs";

/**
 * Reads the local .xlsx sheet. Only the first worksheet is used.
 * Headers are matched leniently: Wallet Address | Token | Proxy | Name.
 */

const normalize = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export async function readXlsx(file) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error(`no worksheet in ${file}`);

  const header = sheet.getRow(1).values ?? [];
  let addressColumn = 0;
  let tokenColumn = 0;
  let proxyColumn = 0;
  let nameColumn = 0;
  for (let i = 1; i < header.length; i += 1) {
    const key = normalize(header[i]);
    if (!addressColumn && ["walletaddress", "address"].includes(key)) addressColumn = i;
    if (!tokenColumn && ["token", "bearer"].includes(key)) tokenColumn = i;
    if (!proxyColumn && ["proxy", "proxies", "proxyurl"].includes(key)) proxyColumn = i;
    if (!nameColumn && ["name", "label", "wallet", "walletname"].includes(key)) nameColumn = i;
  }
  if (!addressColumn || !tokenColumn) {
    throw new Error(
      `${file}: sheet "${sheet.name}" needs "Wallet Address" and "Token" headers (found: ${header.slice(1).join(" | ")})`,
    );
  }

  const wallets = [];
  const seen = new Set();
  const cell = (row, column) => (column ? String(row.getCell(column).value ?? "").trim() : "");
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const address = cell(row, addressColumn).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) continue;
    if (seen.has(address)) continue;
    seen.add(address);
    wallets.push({
      row: r,
      name: cell(row, nameColumn) || address.slice(0, 10),
      address,
      token: cell(row, tokenColumn),
      proxy: cell(row, proxyColumn),
    });
  }
  return { sheet: sheet.name, wallets };
}
