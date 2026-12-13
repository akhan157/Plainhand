// SafariDriver can time out while a cold simulator is still launching Safari.
// Reuse the running service and retry only the initial iOS connection.
export async function openSafariSession(mobile, connect, evidence) {
  evidence.sessionAttempts = 1;
  try {
    return await connect();
  } catch (error) {
    if (!mobile || error.name !== 'SessionNotCreatedError' ||
        !error.message.includes('timed out while connecting to a Safari instance') ||
        !error.message.includes('RWIApplication')) throw error;
    evidence.sessionAttempts++;
    console.warn('Simulator Safari was still starting at connection timeout. Retrying once.');
    return connect();
  }
}
