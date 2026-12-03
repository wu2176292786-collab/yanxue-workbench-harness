/**
 * SMS sending behind an interface — delivery mechanism is swappable.
 *
 *  - LogSmsSender      — default: writes the code to the server log. In dev
 *    mode (AUTH_DEV_MODE=true) the route also returns the code as `devCode`
 *    so the login flow is testable end-to-end without a carrier.
 *  - TencentSmsSender  — config-reading STUB. Tencent SMS requires the
 *    tcpservice v3 signing protocol; credentials don't exist yet, so this
 *    class validates its config and throws not-configured rather than
 *    pretending to send. Real wiring lands when credentials arrive.
 */
import { config } from '../config.ts';

export interface SmsSender {
  readonly id: string;
  send(phone: string, code: string): Promise<void>;
}

export class LogSmsSender implements SmsSender {
  readonly id = 'log';

  async send(phone: string, code: string): Promise<void> {
    // Deliberate: the code hits the SERVER LOG, never any API response (except
    // devMode's devCode). This is the whole point of dev mode: the flow is
    // fully exercisable without a carrier account.
    console.log(`[sms:log] verification code for ${phone}: ${code} (valid 10 minutes)`);
  }
}

export class TencentSmsSender implements SmsSender {
  readonly id = 'tencent';

  async send(phone: string, _code: string): Promise<void> {
    void _code;
    const t = config.sms.tencent;
    const missing = [
      ['secretId', t.secretId],
      ['secretKey', t.secretKey],
      ['appId', t.appId],
      ['sign', t.sign],
      ['templateId', t.templateId],
    ]
      .filter(([, v]) => !v)
      .map(([k]) => k);
    throw new Error(
      `TencentSmsSender is not configured (missing: ${missing.join(', ') || 'implementation'}). ` +
        `Real SMS wiring arrives with carrier credentials — refusing to silently drop a code for ${phone}.`,
    );
  }
}

export function selectSmsSender(): SmsSender {
  if (config.sms.provider === 'tencent') return new TencentSmsSender();
  return new LogSmsSender();
}
