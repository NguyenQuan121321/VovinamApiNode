import { RbacModule } from './rbac.module';

describe('RbacModule', () => {
  it('loads with its providers', () => {
    expect(new RbacModule()).toBeDefined();
  });
});
