/**
 * Pure-JS MQTT 3.1.1 over WebSocket packet codec (zero external dependencies)
 * for fallback WebRTC signaling and room-wide shard directory gossip over public WSS brokers.
 */

export function mqttRemLen(len) {
  const out = [];
  do {
    let b = len & 0x7f;
    len >>= 7;
    if (len > 0) b |= 0x80;
    out.push(b);
  } while (len > 0);
  return out;
}

export function mqttStr(s) {
  const b = new TextEncoder().encode(s);
  return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
}

export function mqttConnectPkt(clientId, keepaliveSec) {
  const ka = Math.max(15, Math.min(120, (keepaliveSec | 0) || 30));
  const vh = [0, 4, 77, 81, 84, 84, 4, 0x02, (ka >> 8) & 0xff, ka & 0xff]; // MQTT, v4, cleanSession
  const pl = mqttStr(clientId);
  return new Uint8Array([0x10, ...mqttRemLen(vh.length + pl.length), ...vh, ...pl]);
}

export function mqttSubscribePkt(pktId, topic) {
  const vh = [(pktId >> 8) & 0xff, pktId & 0xff];
  const pl = [...mqttStr(topic), 0x00]; // QoS 0
  return new Uint8Array([0x82, ...mqttRemLen(vh.length + pl.length), ...vh, ...pl]);
}

export function mqttUnsubscribePkt(pktId, topic) {
  const vh = [(pktId >> 8) & 0xff, pktId & 0xff];
  const pl = mqttStr(topic);
  return new Uint8Array([0xa2, ...mqttRemLen(vh.length + pl.length), ...vh, ...pl]);
}

export function mqttPublishPkt(topic, text) {
  const tb = mqttStr(topic);
  const pb = new TextEncoder().encode(text);
  return new Uint8Array([0x30, ...mqttRemLen(tb.length + pb.length), ...tb, ...pb]);
}

export function mqttDecodePackets(buf) {
  const u = new Uint8Array(buf);
  const out = [];
  let i = 0;
  while (i < u.length) {
    const hdr = u[i++];
    const type = hdr >> 4;
    let mul = 1;
    let rem = 0;
    while (i < u.length) {
      const b = u[i++];
      rem += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) break;
      mul *= 128;
    }
    if (i + rem > u.length) break;
    const body = u.subarray(i, i + rem);
    i += rem;
    if (type === 3 && body.length >= 2) {
      const tlen = (body[0] << 8) | body[1];
      const topic = 2 + tlen <= body.length ? new TextDecoder().decode(body.subarray(2, 2 + tlen)) : "";
      let pos = 2 + tlen;
      if ((hdr & 0x06) !== 0) pos += 2; // skip packet id if QoS > 0
      if (pos <= body.length) {
        out.push({ type, topic, text: new TextDecoder().decode(body.subarray(pos)) });
      }
    } else {
      out.push({ type, topic: "", text: "" });
    }
  }
  return out;
}
