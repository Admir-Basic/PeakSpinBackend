import { DEFAULT_GEO_DB, downloadGeoDb } from '../src/geo';

/**
 * PLAN A14.1: skine bazu država DB-IP "IP to Country Lite" (CC BY 4.0, besplatna, mjesečno) u data/geo/country.mmdb.
 * Na serveru jednom mjesečno iz crona; server novi fajl učita sam (najkasnije za sat). Putanja: `GEOIP_DB` ili zadana.
 * Uslov licence: link "IP Geolocation by DB-IP" (https://db-ip.com) na web stranici (politika privatnosti) i u dashboardu.
 */
const path = process.env.GEOIP_DB || DEFAULT_GEO_DB;
const month = await downloadGeoDb(path);
console.log(`DB-IP baza država ${month} → ${path}`);
