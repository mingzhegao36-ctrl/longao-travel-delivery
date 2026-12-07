import { Injectable } from '@nestjs/common';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { config, fail, sha, uuid } from './admin-http.js';

export interface RecoveryChannel {
  channel_id: string;
  staff_id: string;
  channel_kind: 'WECHAT_OWNER' | 'CONTROLLED_DELIVERY';
  provider_reference: string;
  status: string;
  proof_digest: string;
}
export interface OwnerProof {
  environment: string;
  appid: string;
  reference: string;
  staffId: string;
  subjectId: string;
  purpose: 'BIND' | 'APPROVE';
  requestId?: string;
  approverId?: string;
  nonceHash?: string;
  expiresAt: number;
  verifiedBy: string[];
}

// Local controlled-delivery adapter, intentionally unavailable in production.
// No HTTP method creates trust evidence or exposes an owner nonce/password token.
@Injectable()
export class AdminRecoveryDelivery {
  private directory() {
    const c = config();
    const path = process.env.ADMIN_RECOVERY_LOCAL_DIR || '';
    const root = resolve('.local/admin-recovery/private');
    const localPath = relative(root, resolve(path));
    const temporary = relative(tmpdir(), resolve(path));
    const allowed = (!localPath.startsWith('..') && !isAbsolute(localPath))
      || (!temporary.startsWith('..') && !isAbsolute(temporary) && temporary.split(sep)[0].startsWith('longao-recovery-'));
    if (!c.local || process.env.ADMIN_RECOVERY_ADAPTER !== 'local-fixture' || !path || !allowed) {
      fail(422, 'RECOVERY_CHANNEL_UNAVAILABLE');
    }
    return resolve(path);
  }
  available() {
    try {
      this.directory();
      return true;
    }
    catch { return false; }
  }
  private async evidence<T>(kind: string, id: string): Promise<T> {
    uuid(id);
    try {
      const value = await readFile(join(this.directory(), kind, id + '.json'), 'utf8');
      if (Buffer.byteLength(value) > 16384) fail(422, 'OWNER_PROOF_REQUIRED');
      return JSON.parse(value) as T;
    } catch {
      fail(422, 'OWNER_PROOF_REQUIRED');
    }
  }
  async channel(channel: RecoveryChannel, purpose: string) {
    const c = config();
    const evidence = await this.evidence<{
      environment: string;
      appid: string;
      staffId: string;
      channelId: string;
      subjectId: string;
      purposes: string[];
      verifiedBy: string[];
      expiresAt: number;
    }>('channels', channel.channel_id);
    if (evidence.environment !== c.environment || evidence.appid !== c.appid
      || evidence.staffId !== channel.staff_id || evidence.channelId !== channel.channel_id
      || evidence.subjectId !== channel.provider_reference || !Array.isArray(evidence.purposes)
      || !evidence.purposes.includes(purpose) || !(evidence.expiresAt > Date.now())
      || !Array.isArray(evidence.verifiedBy) || new Set(evidence.verifiedBy).size < 2
      || evidence.verifiedBy.includes(channel.staff_id) || sha(JSON.stringify(evidence)) !== channel.proof_digest) {
      fail(422, 'OWNER_PROOF_REQUIRED');
    }
  }
  async proof(reference: string, purpose: OwnerProof['purpose']) {
    const proof = await this.evidence<OwnerProof>('proofs', reference);
    const c = config();
    if (proof.reference !== reference || proof.environment !== c.environment || proof.appid !== c.appid
      || proof.purpose !== purpose || !(proof.expiresAt > Date.now())
      || !Array.isArray(proof.verifiedBy) || new Set(proof.verifiedBy).size < 2
      || proof.verifiedBy.includes(proof.staffId)) fail(422, 'OWNER_PROOF_REQUIRED');
    return proof;
  }
  async deliver(channel: RecoveryChannel, requestId: string, kind: 'owner-confirm' | 'credential', value: string) {
    const directory = join(this.directory(), 'delivery', uuid(channel.channel_id));
    await mkdir(directory, { recursive: true });
    try {
      await writeFile(join(directory, uuid(requestId) + '-' + kind + '.json'), JSON.stringify({
        fixtureOnly: true, requestId, staffId: channel.staff_id, kind, value,
      }), { flag: 'wx', mode: 0o600 });
    } catch {
      // Never overwrite or claim successful repeated delivery after an uncertain write.
      fail(422, 'RECOVERY_CHANNEL_UNAVAILABLE');
    }
  }
}
