// Metadata only. A body read completion is observable; TCP packet boundaries are not.
function deliveryObservation(started = performance.now()) {
  let receiveChunks = 0, firstTextMs = null, terminalMs = null;
  let firstTextChunk = null, terminalChunk = null;
  return {
    receive() { return { ordinal: ++receiveChunks, ms: performance.now() - started }; },
    text(receive) {
      if (firstTextChunk === null) { firstTextChunk = receive.ordinal; firstTextMs = receive.ms; }
    },
    terminal(receive) {
      if (terminalChunk === null) { terminalChunk = receive.ordinal; terminalMs = receive.ms; }
    },
    summary(valid) {
      const textInEarlierReceive = firstTextChunk !== null && terminalChunk !== null && firstTextChunk < terminalChunk;
      return { clock: 'monotonic_ms_since_request_start', boundary: 'http_body_read_completion',
        firstTextMs, terminalMs, firstTextChunk, terminalChunk, receiveChunks, textInEarlierReceive,
        classification: !valid || firstTextChunk === null || terminalChunk === null ? 'INVALID_OR_INCOMPLETE' :
          textInEarlierReceive ? 'INCREMENTAL_DELIVERY_OBSERVED' : 'ORDERED_SSE_INCREMENTAL_NOT_ESTABLISHED' };
    },
  };
}
module.exports = { deliveryObservation };
