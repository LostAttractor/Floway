import type { QoderRegion } from './regions.ts';
import { isRecord, nonEmptyStringField, type UpstreamRecord } from '@floway-dev/provider';

export interface QoderConfig {
  region: QoderRegion;
  userId: string;
  userName: string;
}

export interface QoderCredential {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export const readQoderCredential = (value: unknown): QoderCredential => {
  if (!isRecord(value) || typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0) throw new TypeError('Malformed Qoder credential expiry');
  return {
    expiresAt: value.expiresAt,
    accessToken: nonEmptyStringField(value.accessToken, 'Qoder access token'),
    refreshToken: nonEmptyStringField(value.refreshToken, 'Qoder refresh token'),
  };
};

export const readQoderConfig = (config: unknown): QoderConfig => {
  if (!isRecord(config) || (config.region !== 'cn' && config.region !== 'global')) throw new TypeError('Malformed Qoder account region');
  return {
    region: config.region,
    userId: nonEmptyStringField(config.userId, 'Qoder user id'),
    userName: nonEmptyStringField(config.userName, 'Qoder user name'),
  };
};

export const readQoderRecord = (record: UpstreamRecord) => {
  if (record.kind !== 'qoder') throw new TypeError(`Expected Qoder upstream, got ${record.kind}`);
  return { config: readQoderConfig(record.config), state: readQoderCredential(record.state) };
};
