# Produkcija: jedan VPS, Docker i automatski deploy

Sve radi na jednom serveru (Contabo Cloud VPS, Ubuntu 24.04) u Dockeru:

| Servis | Šta radi | Napolje |
|---|---|---|
| `caddy` | https certifikati (Let's Encrypt) i prosljeđivanje po adresi | 80, 443 |
| `website` | web stranica (statični export) | `WEB_HOST` |
| `backend` | REST `:2568` i Colyseus sobe `:2567` | `API_HOST`, `PLAY_HOST` (wss) |
| `dashboard` | admin panel | `DASH_HOST` |
| `postgres` | baza | samo u docker mreži |
| `backup` | `pg_dump` svaki dan u `/opt/peakspin/backups`, čuva 14 dana | ne |

Na serveru:
```
/opt/peakspin/.env          tajne i adrese (iz env.production.example), nikad u git
/opt/peakspin/backend/      kod backend repozitorija (ima deploy/)
/opt/peakspin/dashboard/
/opt/peakspin/website/
/opt/peakspin/backups/      kopije baze
```

Deploy: push na `main` u bilo kojem od tri repozitorija → GitHub Actions pusti testove → ako prođu, kopira kod na server (`rsync`) i pokrene `deploy/deploy.sh <servis>` (novi build tog servisa i restart). Baza i podaci ostaju u docker volumenima.

## 1. Domena i DNS
Za sada je PeakSpin na poddomeni `peakspin.spillthegames.com` (kad se odluči novo ime igre, mijenjaju se samo adrese u `.env` i u aplikaciji). U DNS-u domene `spillthegames.com` dodaj **A zapise** na IP servera:
```
peakspin          A  <IP servera>     → peakspin.spillthegames.com (web)
api.peakspin      A  <IP servera>     → api.peakspin.spillthegames.com (REST)
play.peakspin     A  <IP servera>     → play.peakspin.spillthegames.com (sobe, wss)
dashboard.peakspin  A  <IP servera>   → dashboard.peakspin.spillthegames.com (dashboard)
```
(ili `peakspin` + `*.peakspin` umjesto četiri zapisa). Ostali zapisi domene (landing `spillthegames.com`, email) ostaju kako jesu.
Ako je DNS na Cloudflareu: ovi zapisi moraju biti **DNS only** (siva oblačić), ne "Proxied". Besplatni Cloudflare certifikat ne pokriva poddomene drugog nivoa (`api.peakspin...`), a Caddy ionako sam uzme certifikat.
Caddy uzima certifikat tek kad adresa pokazuje na server.

## 2. Prvo podešavanje servera (jednom)
Prijava sa svog računara: `ssh root@<IP>` (lozinka iz Contaba).

```bash
apt update && apt -y upgrade
apt -y install docker.io docker-compose-v2 rsync ufw

# korisnik za deploy (GitHub Actions se prijavljuje kao on)
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
mkdir -p /opt/peakspin && chown deploy:deploy /opt/peakspin

# firewall: samo SSH i web
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable
```

**SSH ključevi.** Na svom računaru (PowerShell):
```powershell
ssh-keygen -t ed25519 -f $HOME\.ssh\peakspin_admin        # tvoj ključ za ulaz na server
ssh-keygen -t ed25519 -f $HOME\.ssh\peakspin_deploy -N '""' # ključ samo za GitHub Actions
```
Javne ključeve (`.pub`) stavi na server:
```bash
# kao root na serveru; sadržaj .pub fajlova zalijepi umjesto <...>
mkdir -p /root/.ssh /home/deploy/.ssh
echo "<peakspin_admin.pub>"  >> /root/.ssh/authorized_keys
echo "<peakspin_deploy.pub>" >> /home/deploy/.ssh/authorized_keys
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
```
Kad ulaz sa ključem radi (`ssh -i $HOME\.ssh\peakspin_admin root@<IP>`), isključi lozinke:
```bash
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && systemctl restart ssh
```

## 3. Tajne na serveru
```bash
su - deploy
nano /opt/peakspin/.env      # sadržaj iz backend/deploy/env.production.example, popuni
chmod 600 /opt/peakspin/.env
openssl rand -hex 32         # za POSTGRES_PASSWORD, JWT_SECRET, ADMIN_TOKEN, DASHBOARD_PASSWORD (svaki svoj)
```
`DASHBOARD_PASSWORD` izaberi sam (dugačka): to je početna lozinka vlasnika `admir` (admir.basic.dev@gmail.com) za dashboard; poslije prve prijave promijeni je u "Admini i pristup". `ADMIN_TOKEN` koristi i dashboard (sam ga uzme iz istog fajla).

## 4. GitHub (u svakom od tri repozitorija: backend, dashboard, website)
Settings → Secrets and variables → Actions:
- **Secrets**: `SSH_HOST` = IP servera, `SSH_USER` = `deploy`, `SSH_KEY` = cijeli sadržaj `peakspin_deploy` (privatni ključ), `SSH_KNOWN_HOSTS` = izlaz `ssh-keyscan -t ed25519 <IP>`.
- **Variables**: `DEPLOY_ENABLED` = `true` (dok je nema, Actions samo testiraju).

Ili kroz `gh` (u folderu svakog repozitorija):
```powershell
gh secret set SSH_HOST --body "<IP>"
gh secret set SSH_USER --body "deploy"
gh secret set SSH_KEY < $HOME\.ssh\peakspin_deploy
ssh-keyscan -t ed25519 <IP> | gh secret set SSH_KNOWN_HOSTS
gh variable set DEPLOY_ENABLED --body "true"
```

## 5. Prvi deploy
Redom: **backend** (nosi `deploy/`), pa dashboard i website. Na GitHubu: Actions → "Test i deploy" → Run workflow (ili push na `main`). Prvi build traje nekoliko minuta. Provjera na serveru:
```bash
cd /opt/peakspin/backend/deploy
docker compose --env-file ../../.env ps
docker compose --env-file ../../.env logs -f backend
```
Pa jednom baza država (i jednom mjesečno, `crontab -e` kao deploy):
```bash
docker compose --env-file ../../.env exec backend pnpm geo:update && docker compose --env-file ../../.env restart backend
# cron: 0 4 1 * * cd /opt/peakspin/backend/deploy && docker compose --env-file ../../.env exec -T backend pnpm geo:update && docker compose --env-file ../../.env restart backend
```
Server pri prvom startu sam primijeni migracije i upiše osnovni sadržaj (pravila, kampanje). Baza je prazna: igrači sa razvojnog računara ne prelaze.

## 6. Aplikacija na produkciju
U `app/src/config.ts`: `RELEASE_API_URL = 'https://api.<domena>'`, `WEBSITE_URL` = `https://<domena>`, staru adresu u `OLD_DEFAULT_API_URLS` (`app/src/store/app.ts`), pa novi release build. Aplikacija sobe nađe sama (`/client-config` daje `wss://PLAY_HOST`).
Web stranica prije objave: `website/src/lib/site.ts` (domena, kontakt email, ko pruža uslugu, država).

## 7. Svakodnevno
- Logovi: `docker compose --env-file ../../.env logs -f backend` (ili `dashboard`, `caddy`).
- Restart: `docker compose --env-file ../../.env restart backend`.
- Vraćanje loše verzije: `git revert` problematičnog commita i push (deploy ide sam).
- Ručni deploy svega: `sh /opt/peakspin/backend/deploy/deploy.sh`.
- Kopije baze: `/opt/peakspin/backups/*.sql.gz`. Povremeno ih skini van servera (`scp`). Vraćanje:
  `gunzip -c backup.sql.gz | docker compose --env-file ../../.env exec -T postgres psql -U peakspin peakspin` (u praznu bazu).

## 8. Kasnije (kad dođe red)
- SMTP (`SMTP_URL`, `MAIL_FROM`) za email kod pri prijavi.
- AdMob: SSV URL `https://<API_HOST>/ads/ssv`; RevenueCat webhook `https://<API_HOST>/iap/webhook` sa `REVENUECAT_WEBHOOK_AUTH`.
- TURN server (coturn) za glas na mrežama koje ne puštaju direktnu vezu.
- Kad bude više igrača: build imagea u GitHub Actions umjesto na serveru, i kopije baze van servera (Object Storage).
