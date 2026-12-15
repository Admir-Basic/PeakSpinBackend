/**
 * Hitna promjena lozinke admin naloga (npr. vlasnik zaboravio lozinku), direktno u bazi.
 * Na serveru:  docker compose exec -e ADMIN_NEW_PASSWORD='nova-duga-lozinka' backend pnpm admin:password admir
 * Lozinka ide kroz okruženje (ne kao argument), da ne ostane u istoriji procesa. Sve sesije tog naloga se odjave.
 */
import { createPrisma } from '../src/db';
import { hashPassword } from '../src/admin-auth';
import { defaultConfig } from '../src/config';

const login = process.argv[2]?.trim().toLowerCase();
const password = process.env.ADMIN_NEW_PASSWORD ?? '';
if (!login || password.length < 10) {
  console.error('Upotreba: ADMIN_NEW_PASSWORD=<bar 10 znakova> pnpm admin:password <korisničko ime ili email>');
  process.exit(1);
}
const db = createPrisma(defaultConfig().databaseUrl);
const user = await db.adminUser.findFirst({ where: { OR: [{ username: login }, { email: login }] } });
if (!user) {
  console.error(`Nema admin naloga "${login}".`);
  process.exit(1);
}
await db.adminUser.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), passwordChangedAt: new Date(), disabled: false } });
await db.adminSession.updateMany({ where: { adminId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
await db.adminAudit.create({ data: { adminId: user.id, username: user.username, action: 'password-reset (skripta na serveru)' } });
console.log(`Lozinka za ${user.username} (${user.role}) je promijenjena, sve sesije su odjavljene.`);
await db.$disconnect();
