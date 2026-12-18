import { requestContext } from './request-context';

describe('requestContext', () => {
  it('returns undefined outside a run scope and propagates state + actor inside', () => {
    expect(requestContext.get()).toBeUndefined();
    requestContext.setActor({
      id: 'u-outside',
      role: 'ADMIN',
      name: 'Outside',
      provinceId: null,
      wardId: null,
      clubId: null,
      scopeLevel: 'PROVINCE',
    });
    expect(requestContext.get()).toBeUndefined();

    requestContext.run({ requestId: 'req-123' }, () => {
      expect(requestContext.get()).toEqual({ requestId: 'req-123' });
      requestContext.setActor({
        id: 'u-1',
        role: 'ADMIN',
        name: 'Admin User',
        provinceId: 'prov-1',
        wardId: null,
        clubId: null,
        scopeLevel: 'PROVINCE',
      });
      expect(requestContext.get()).toEqual({
        requestId: 'req-123',
        actor: {
          id: 'u-1',
          role: 'ADMIN',
          name: 'Admin User',
          provinceId: 'prov-1',
          wardId: null,
          clubId: null,
          scopeLevel: 'PROVINCE',
        },
      });
    });

    expect(requestContext.get()).toBeUndefined();
  });
});
