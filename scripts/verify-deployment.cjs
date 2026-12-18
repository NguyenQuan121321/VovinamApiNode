function matchesDeployment(version, expectedCommit, healthStatus, readyStatus) {
  return (
    /^[a-f0-9]{40}$/i.test(expectedCommit) &&
    version?.data?.commit === expectedCommit &&
    healthStatus === 200 &&
    readyStatus === 200
  );
}

async function verifyDeployment(baseUrl, expectedCommit) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || !/^[a-f0-9]{40}$/i.test(expectedCommit)) {
    throw new Error('A HTTPS deployment URL and full commit are required');
  }
  let lastStatus = {
    versionStatus: null,
    observedCommit: null,
    healthStatus: null,
    readyStatus: null,
    error: null,
  };
  for (let attempt = 1; attempt <= 60; attempt += 1) {
    lastStatus = {
      versionStatus: null,
      observedCommit: null,
      healthStatus: null,
      readyStatus: null,
      error: null,
    };
    try {
      const versionResponse = await fetch(new URL('/version', base), {
        signal: AbortSignal.timeout(6000),
      });
      lastStatus.versionStatus = versionResponse.status;
      if (versionResponse.ok) {
        const version = await versionResponse.json();
        lastStatus.observedCommit = version?.data?.commit ?? null;
        if (lastStatus.observedCommit === expectedCommit) {
          const health = await fetch(new URL('/healthz', base), {
            signal: AbortSignal.timeout(6000),
          });
          const ready = await fetch(new URL('/readyz', base), {
            signal: AbortSignal.timeout(6000),
          });
          lastStatus.healthStatus = health.status;
          lastStatus.readyStatus = ready.status;
          if (matchesDeployment(version, expectedCommit, health.status, ready.status)) {
            console.log(
              JSON.stringify({
                commit: expectedCommit,
                health: health.status,
                readiness: ready.status,
                attempt,
              }),
            );
            return;
          }
        }
      }
    } catch (error) {
      // Startup and traffic switching may briefly interrupt a probe.
      lastStatus.error = error instanceof Error ? error.name : 'fetch_error';
    }
    if (attempt % 10 === 0 || attempt === 60) {
      console.log(
        `Deployment verification pending (attempt ${attempt}/60): ${JSON.stringify(lastStatus)}`,
      );
    } else {
      console.log(`Deployment verification pending (attempt ${attempt}/60)`);
    }
    if (attempt < 60) await new Promise((resolve) => setTimeout(resolve, 10000));
  }
  throw new Error(
    `Deployment identity or readiness was not verified (expected=${expectedCommit}, last=${JSON.stringify(lastStatus)})`,
  );
}

if (require.main === module) {
  verifyDeployment(process.env.SMOKE_TEST_URL, process.env.GITHUB_SHA).catch((error) => {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.error(`::error::${error.message}`);
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  });
}

module.exports = { matchesDeployment };
