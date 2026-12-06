import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { loadShed } from './load-shed';

type FakeRes = Response & EventEmitter & { code?: number; headers: Record<string, string> };

function fakeRes(): FakeRes {
  const res = new EventEmitter() as FakeRes;
  res.headers = {};
  res.setHeader = ((name: string, value: string) => {
    res.headers[name] = value;
    return res;
  }) as never;
  res.status = ((code: number) => {
    res.code = code;
    return res;
  }) as never;
  res.json = jest.fn() as never;
  return res;
}

const req = (path: string) => ({ path }) as Request;

describe('loadShed', () => {
  it('passes requests up to the cap, refuses the next with 503, and frees a slot on finish', () => {
    const shed = loadShed(2);
    const next = jest.fn();
    const a = fakeRes();
    const b = fakeRes();
    const c = fakeRes();
    shed(req('/api/records'), a, next);
    shed(req('/api/records'), b, next);
    shed(req('/api/records'), c, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(c.code).toBe(503);
    expect(c.headers['Retry-After']).toBe('5');

    a.emit('finish');
    a.emit('close');
    expect(shed.inFlight()).toBe(1);
    const d = fakeRes();
    shed(req('/api/records'), d, next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('frees the slot when the client disconnects before the response finishes', () => {
    const shed = loadShed(1);
    const a = fakeRes();
    shed(req('/api/records'), a, jest.fn());
    a.emit('close');
    expect(shed.inFlight()).toBe(0);
  });

  it('never refuses a health check', () => {
    const shed = loadShed(1);
    const next = jest.fn();
    shed(req('/api/records'), fakeRes(), next);
    shed(req('/api/health/ready'), fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(2);
  });
});
