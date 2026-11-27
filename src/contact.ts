import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sendSmtp } from './auth/mailer';
import type { Db } from './db';

export const CONTACT_TOPICS = ['support', 'bug', 'idea', 'account', 'other'] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];

const TOPIC_NAME: Record<ContactTopic, string> = { support: 'Pomoć', bug: 'Greška', idea: 'Prijedlog', account: 'Nalog i podaci', other: 'Ostalo' };

/** Forma sa web stranice. `website` je zamka za botove: ljudi ga ne vide, pa mora ostati prazan. */
export const ContactInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  email: z.string().trim().max(120).pipe(z.email()),
  topic: z.enum(CONTACT_TOPICS),
  message: z.string().trim().min(10).max(3000),
  lang: z.enum(['bs', 'en']).default('bs'),
  website: z.string().max(200).optional(),
});
export type ContactInput = z.infer<typeof ContactInputSchema>;

export const ContactStatusSchema = z.object({ status: z.enum(['new', 'done']) });

export interface ContactMessageDto {
  id: string;
  name: string;
  email: string;
  topic: string;
  message: string;
  lang: string;
  status: string;
  createdAt: string;
}

/** Obavijest adminu o novoj poruci (email ili konzola). Greška pri slanju ne ruši spremanje poruke. */
export type ContactNotifier = (m: ContactMessageDto) => Promise<void>;

export function createContactNotifier(env: { smtpUrl?: string; mailFrom?: string; contactEmail?: string }): ContactNotifier {
  if (!env.smtpUrl || !env.contactEmail) return async (m) => console.log(`[kontakt] nova poruka od ${m.email} (${m.topic})`);
  const opts = { url: env.smtpUrl, from: env.mailFrom ?? 'PeakSpin <no-reply@peakspin.app>' };
  const to = env.contactEmail;
  return async (m) => {
    await sendSmtp(opts, {
      to,
      subject: `PeakSpin kontakt: ${TOPIC_NAME[m.topic as ContactTopic] ?? m.topic} (${m.name})`,
      text: `Od: ${m.name} <${m.email}>\nTema: ${TOPIC_NAME[m.topic as ContactTopic] ?? m.topic}\nJezik: ${m.lang}\n\n${m.message}\n\n(Poruka je i u dashboardu, Kontakt.)\n`,
    });
  };
}

/** Najviše `max` poruka po IP adresi u `windowMs` (u memoriji; dovoljno za jedan server). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 60 * 60 * 1000,
  ) {}
  allow(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    return true;
  }
}

const dto = (r: { id: string; name: string; email: string; topic: string; message: string; lang: string; status: string; createdAt: Date }): ContactMessageDto => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
});

export class ContactService {
  constructor(
    private readonly db: Db,
    private readonly notify: ContactNotifier,
  ) {}

  /** Spremi poruku; `null` kad je popunjena zamka (bot): odgovor je isti, ali se ništa ne sprema. */
  async submit(input: ContactInput): Promise<ContactMessageDto | null> {
    if (input.website) return null;
    const row = await this.db.contactMessage.create({ data: { name: input.name, email: input.email, topic: input.topic, message: input.message, lang: input.lang } });
    const m = dto(row);
    this.notify(m).catch((e) => console.error('[kontakt] email nije poslan:', (e as Error).message));
    return m;
  }

  async list(status?: 'new' | 'done', limit = 200): Promise<ContactMessageDto[]> {
    const rows = await this.db.contactMessage.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map(dto);
  }

  async setStatus(id: string, status: 'new' | 'done'): Promise<ContactMessageDto | null> {
    const r = await this.db.contactMessage.updateMany({ where: { id }, data: { status } });
    if (r.count === 0) return null;
    return dto(await this.db.contactMessage.findUniqueOrThrow({ where: { id } }));
  }

  async remove(id: string): Promise<boolean> {
    return (await this.db.contactMessage.deleteMany({ where: { id } })).count > 0;
  }
}

const UUID = /^[0-9a-f-]{36}$/i;

/** Javna ruta za formu. Admin rute (lista, status, brisanje) su u app.ts pod /admin. */
export async function contactRoutes(http: FastifyInstance, contact: ContactService, limiter = new RateLimiter()) {
  http.post('/contact', async (req, reply) => {
    const b = ContactInputSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (!limiter.allow(req.ip)) return reply.code(429).send({ error: 'TOO_MANY_REQUESTS' });
    await contact.submit(b.data);
    return { ok: true };
  });
}

export async function contactAdminRoutes(admin: FastifyInstance, contact: ContactService) {
  admin.get<{ Querystring: { status?: string } }>('/contact', async (req) => {
    const s = req.query.status;
    return contact.list(s === 'new' || s === 'done' ? s : undefined);
  });
  admin.patch<{ Params: { id: string } }>('/contact/:id', async (req, reply) => {
    const b = ContactStatusSchema.safeParse(req.body);
    if (!b.success || !UUID.test(req.params.id)) return reply.code(400).send({ error: 'BAD_REQUEST' });
    const m = await contact.setStatus(req.params.id, b.data.status);
    return m ?? reply.code(404).send({ error: 'NOT_FOUND' });
  });
  admin.delete<{ Params: { id: string } }>('/contact/:id', async (req, reply) => {
    if (!UUID.test(req.params.id) || !(await contact.remove(req.params.id))) return reply.code(404).send({ error: 'NOT_FOUND' });
    return { ok: true };
  });
}
