/**
 * Protocol Buffer wire encoder/decoder for Antigravity IDE's UnifiedStateSync
 * entries stored in state.vscdb (`antigravityUnifiedStateSync.oauthToken` and
 * `antigravityUnifiedStateSync.userStatus`).
 */
export class ProtobufUtils {
  private static concatBytes(...parts: Uint8Array[]): Uint8Array {
    const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return merged;
  }

  public static encodeVarint(value: number | bigint): Uint8Array {
    const buf: number[] = [];
    let val = BigInt(value);
    while (val >= 128n) {
      buf.push(Number((val & 127n) | 128n));
      val >>= 7n;
    }
    buf.push(Number(val));
    return new Uint8Array(buf);
  }

  public static encodeVarintField(fieldNum: number, value: number): Uint8Array {
    const tag = (fieldNum << 3) | 0;
    return this.concatBytes(this.encodeVarint(tag), this.encodeVarint(value));
  }

  public static encodeLenDelimField(fieldNum: number, data: Uint8Array): Uint8Array {
    const tag = (fieldNum << 3) | 2;
    const tagBytes = this.encodeVarint(tag);
    const lenBytes = this.encodeVarint(data.length);
    return this.concatBytes(tagBytes, lenBytes, data);
  }

  public static encodeStringField(fieldNum: number, value: string): Uint8Array {
    return this.encodeLenDelimField(fieldNum, Buffer.from(value, 'utf-8'));
  }

  public static createOAuthInfo(
    accessToken: string,
    refreshToken: string,
    expirySeconds: number,
    isGcpTos = false,
    email?: string,
  ): Uint8Array {
    let effectiveGcpTos = isGcpTos;
    if (effectiveGcpTos && email) {
      const lower = email.toLowerCase();
      if (lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com')) {
        effectiveGcpTos = false;
      }
    }

    const field1 = this.encodeStringField(1, accessToken);
    const field2 = this.encodeStringField(2, 'Bearer');
    const field3 = this.encodeStringField(3, refreshToken);

    const timestampMsg = this.encodeVarintField(1, Math.max(0, Math.floor(expirySeconds)));
    const field4 = this.encodeLenDelimField(4, timestampMsg);
    const field6 = effectiveGcpTos ? this.encodeVarintField(6, 1) : new Uint8Array();

    return this.concatBytes(field1, field2, field3, field4, field6);
  }

  public static createUnifiedStateEntry(sentinelKey: string, payload: Uint8Array): string {
    const payloadBase64 = Buffer.from(payload).toString('base64');
    const row = this.encodeStringField(1, payloadBase64);
    const dataEntry = this.concatBytes(
      this.encodeStringField(1, sentinelKey),
      this.encodeLenDelimField(2, row),
    );
    const topic = this.encodeLenDelimField(1, dataEntry);
    return Buffer.from(topic).toString('base64');
  }

  public static createUnifiedOAuthToken(
    accessToken: string,
    refreshToken: string,
    expirySeconds: number,
    isGcpTos = false,
    email?: string,
  ): string {
    const oauthInfo = this.createOAuthInfo(
      accessToken,
      refreshToken,
      expirySeconds,
      isGcpTos,
      email,
    );
    return this.createUnifiedStateEntry('oauthTokenInfoSentinelKey', oauthInfo);
  }

  public static encodeUserStatusPayloadBase64(email: string, name?: string): string {
    const parts: Uint8Array[] = [
      this.encodeStringField(3, name || email),
      this.encodeStringField(7, email),
    ];
    return Buffer.from(this.concatBytes(...parts)).toString('base64');
  }

  public static createUnifiedUserStatus(email: string, name?: string): string {
    const parts: Uint8Array[] = [
      this.encodeStringField(3, name || email),
      this.encodeStringField(7, email),
    ];
    const payload = this.concatBytes(...parts);
    return this.createUnifiedStateEntry('userStatusSentinelKey', payload);
  }

  public static extractEmailFromUserStatusBase64(base64Value: string): string | null {
    if (!base64Value) {
      return null;
    }
    try {
      const raw = Buffer.from(base64Value, 'base64').toString('utf-8');
      const match = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.exec(raw);
      return match ? match[0].trim().toLowerCase() : null;
    } catch {
      return null;
    }
  }
}
