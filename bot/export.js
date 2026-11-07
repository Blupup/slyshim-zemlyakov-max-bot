export function csvCell(value){
 const raw=String(value??'');
 // Prevent spreadsheet formula injection even if values come from free-form names.
 const safe=/^[=+@\-]/.test(raw)?`'${raw}`:raw;
 return `"${safe.replaceAll('"','""')}"`;
}
export function toCsv(rows,headers){
 return '\ufeff'+[headers.map(csvCell).join(','),...rows.map(row=>headers.map(k=>csvCell(row[k])).join(','))].join('\r\n');
}
