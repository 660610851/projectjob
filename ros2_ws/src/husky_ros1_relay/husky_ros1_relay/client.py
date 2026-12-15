"""
ROS-free rosbridge v2 client of the relay.

Connection, reconnect, link-stall detection and the velocity command path. The ROS node
(relay_node.py) only feeds it commands and receives messages through a callback.

Threads:
- io thread: connect (with backoff), advertise/subscribe, then read frames, send a WebSocket
  ping every ping_interval_s and drop the link when nothing (data or pong) arrived for
  stall_timeout_s. A dropped link is aborted with a TCP reset, so commands still queued in
  the kernel are discarded instead of being delivered late.
- send thread: sends the latest velocity command once, if it is at most cmd_max_age_s old
  and the link is fresh. Commands are never re-sent; the buffer is cleared on disconnect and
  on connect, so nothing old is replayed after a reconnect.

When the link is down nothing is sent at all: the Husky's own cmd_vel timeout stops it.
"""

from dataclasses import dataclass
import socket
import struct
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from .convert import advertise_op, encode, parse_incoming, publish_op, subscribe_op
from .timing import Backoff, LatestCommand
from .topics import FromHusky, TopicTable


@dataclass
class ClientParams:
    """Parameters of the rosbridge client (seconds)."""

    url: str = 'ws://192.168.131.1:9090'
    connect_timeout_s: float = 2.0
    io_timeout_s: float = 0.1
    reconnect_initial_s: float = 1.0
    reconnect_max_s: float = 5.0
    ping_interval_s: float = 0.25
    stall_timeout_s: float = 1.0
    cmd_max_age_s: float = 0.2

    def check(self) -> None:
        """Raise ValueError on bad values."""
        if not self.url.startswith(('ws://', 'wss://')):
            raise ValueError(f'url must start with ws:// or wss://, got {self.url!r}')
        for name in ('connect_timeout_s', 'io_timeout_s', 'reconnect_initial_s',
                     'ping_interval_s', 'stall_timeout_s', 'cmd_max_age_s'):
            if not getattr(self, name) > 0.0:
                raise ValueError(f'{name} must be > 0')
        if self.reconnect_max_s < self.reconnect_initial_s:
            raise ValueError('reconnect_max_s must be >= reconnect_initial_s')
        if self.stall_timeout_s <= self.ping_interval_s:
            raise ValueError('stall_timeout_s must be > ping_interval_s')


class WebSocketConnection:
    """One rosbridge connection over websocket-client (Ubuntu apt python3-websocket)."""

    def __init__(self, url: str, connect_timeout_s: float, io_timeout_s: float):
        import websocket  # python3-websocket; imported here so tests can run without it
        self._mod = websocket
        self._ws = websocket.create_connection(
            url, timeout=connect_timeout_s, enable_multithread=True,
            sockopt=((socket.IPPROTO_TCP, socket.TCP_NODELAY, 1),))
        self._ws.settimeout(io_timeout_s)

    def send_text(self, text: str) -> None:
        """Send one text frame (thread safe)."""
        self._ws.send(text)

    def ping(self) -> None:
        """Send a WebSocket ping; rosbridge answers with a pong."""
        self._ws.ping()

    def recv(self) -> Optional[Tuple[str, Any]]:
        """Return ('text', str), ('binary', bytes) or ('control', bytes); None on timeout."""
        abnf = self._mod.ABNF
        try:
            opcode, data = self._ws.recv_data(control_frame=True)
        except self._mod.WebSocketTimeoutException:
            return None
        if opcode == abnf.OPCODE_TEXT:
            return 'text', data.decode('utf-8', errors='replace')
        if opcode == abnf.OPCODE_BINARY:
            return 'binary', data
        if opcode == abnf.OPCODE_CLOSE:
            raise ConnectionError('closed by rosbridge')
        return 'control', data

    def abort(self) -> None:
        """Close at once with a TCP reset: unsent data (old commands) is discarded."""
        sock = self._ws.sock
        try:
            if sock is not None:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
        except OSError:
            pass
        self._ws.shutdown()

    def close(self) -> None:
        """Close cleanly (WebSocket close handshake), for a normal shutdown."""
        try:
            self._ws.close(timeout=0.5)
        except Exception:  # noqa: B902 - closing a broken socket must never raise
            self._ws.shutdown()


Connect = Callable[[str, float, float], Any]
OnMessage = Callable[[FromHusky, Dict[str, Any]], None]


class RosbridgeClient:
    """Relay link to the Husky's ROS1 rosbridge. All public methods are thread safe."""

    def __init__(self, params: ClientParams, table: TopicTable, on_message: OnMessage,
                 logger: Any, connect: Optional[Connect] = None,
                 clock: Callable[[], float] = time.monotonic):
        params.check()
        self.params = params
        self.table = table
        self._on_message = on_message
        self._log = logger
        self._connect = connect or WebSocketConnection
        self._clock = clock
        self._by_ros1 = {f.ros1_topic: f for f in table.from_husky}
        self._cmd_topic = table.to_husky[0].ros1_topic if table.to_husky else None

        self._lock = threading.Condition()
        self._send_lock = threading.Lock()  # one sender at a time; final zero is last
        self._stop = threading.Event()
        self._closing = False
        self._conn: Optional[Any] = None
        self._fail_reason: Optional[str] = None
        self._cmd = LatestCommand(params.cmd_max_age_s)
        self._backoff = Backoff(params.reconnect_initial_s, params.reconnect_max_s)
        self._last_rx = 0.0
        self._connected_at: Optional[float] = None
        self._last_msg: Dict[str, float] = {}
        self._connections = 0
        self._last_error = ''
        self._cmd_sent = 0
        self._cmd_dropped_no_link = 0
        self._log_times: Dict[str, float] = {}
        self._threads: List[threading.Thread] = []
        self.on_state_change: Optional[Callable[[bool], None]] = None

    # --- public API ---------------------------------------------------------------------
    def start(self) -> None:
        """Start the io and send threads."""
        self._threads = [threading.Thread(target=self._io_loop, name='relay-io', daemon=True),
                         threading.Thread(target=self._send_loop, name='relay-send',
                                          daemon=True)]
        for t in self._threads:
            t.start()

    def stop(self, final_cmd: Optional[Dict[str, Any]] = None) -> None:
        """Stop the threads. final_cmd (e.g. a zero twist) is the last command sent."""
        with self._lock:
            self._closing = True  # no new commands from here on
            self._cmd.clear()
        with self._send_lock:
            with self._lock:
                conn = self._conn
            if conn is not None and final_cmd is not None and self._cmd_topic:
                try:
                    conn.send_text(encode(publish_op(self._cmd_topic, final_cmd)))
                except Exception:  # noqa: B902 - best effort on shutdown
                    pass
        with self._lock:
            self._stop.set()
            self._lock.notify_all()
        for t in self._threads:
            t.join(timeout=2.0)

    def connected(self) -> bool:
        """Return True while a rosbridge connection is up."""
        with self._lock:
            return self._conn is not None

    def send_cmd(self, cmd: Dict[str, Any]) -> bool:
        """Queue a ROS1 Twist dict for sending. Returns False (dropped) if not connected."""
        with self._lock:
            if self._conn is None or self._cmd_topic is None or self._closing:
                self._cmd_dropped_no_link += 1
                return False
            self._cmd.put(cmd, self._clock())
            self._lock.notify_all()
            return True

    def snapshot(self) -> Dict[str, Any]:
        """Link state for /husky/relay_state."""
        with self._lock:
            now = self._clock()
            connected = self._conn is not None
            ages = {f.ros2_topic: (round(now - self._last_msg[f.ros1_topic], 3)
                                   if f.ros1_topic in self._last_msg else None)
                    for f in self.table.from_husky}
            return {
                'connected': connected,
                'url': self.params.url,
                'connected_for_s': (round(now - self._connected_at, 1)
                                    if connected and self._connected_at is not None else 0.0),
                'rx_age_s': round(now - self._last_rx, 3) if connected else None,
                'msg_age_s': ages,
                'connections': self._connections,
                'last_error': self._last_error,
                'cmd_sent': self._cmd_sent,
                'cmd_dropped_stale': self._cmd.dropped_stale,
                'cmd_dropped_replaced': self._cmd.dropped_replaced,
                'cmd_dropped_no_link': self._cmd_dropped_no_link,
            }

    # --- threads ------------------------------------------------------------------------
    def _io_loop(self) -> None:
        while not self._stop.is_set():
            conn = self._open()
            if conn is None:
                self._stop.wait(self._backoff.next_delay())
                continue
            reason = self._serve(conn)
            with self._lock:
                if self._conn is conn:
                    self._conn = None
                self._cmd.clear()
                self._connected_at = None
                if not self._stop.is_set():
                    self._last_error = reason
            if self._stop.is_set():
                conn.close()
                break
            conn.abort()
            self._log.warning(f'rosbridge link DOWN ({reason}); velocity commands stopped, '
                              f'reconnecting to {self.params.url}')
            self._notify(False)
            self._stop.wait(self._backoff.next_delay())

    def _open(self) -> Optional[Any]:
        p = self.params
        try:
            conn = self._connect(p.url, p.connect_timeout_s, p.io_timeout_s)
        except Exception as e:  # noqa: B902 - any failure means: retry later
            self._note_error(f'cannot connect to {p.url}: {e}')
            return None
        try:
            if self._cmd_topic is not None:
                t = self.table.to_husky[0]
                conn.send_text(encode(advertise_op(t.ros1_topic, t.ros1_type)))
            for f in self.table.from_husky:
                conn.send_text(encode(subscribe_op(f.ros1_topic, f.ros1_type, f.throttle_ms)))
        except Exception as e:  # noqa: B902
            conn.abort()
            self._note_error(f'rosbridge handshake failed: {e}')
            return None
        with self._lock:
            now = self._clock()
            self._conn = conn
            self._fail_reason = None
            self._last_rx = now
            self._connected_at = now
            self._connections += 1
            self._cmd.clear()
        self._backoff.reset()
        self._log.info(f'rosbridge link UP: {p.url} ({len(self.table.from_husky)} topics '
                       f'from the Husky, cmd -> {self._cmd_topic})')
        self._notify(True)
        return conn

    def _serve(self, conn: Any) -> str:
        """Read until the link fails or stop(); return the reason."""
        p = self.params
        last_ping = self._clock()
        while not self._stop.is_set():
            now = self._clock()
            with self._lock:
                silent = now - self._last_rx
                if self._fail_reason:
                    return self._fail_reason
            if silent > p.stall_timeout_s:
                return f'no data or pong for {silent:.2f} s (link stalled)'
            try:
                if now - last_ping >= p.ping_interval_s:
                    conn.ping()
                    last_ping = now
                item = conn.recv()
            except Exception as e:  # noqa: B902 - any socket error ends this connection
                with self._lock:
                    return self._fail_reason or f'connection lost: {e or type(e).__name__}'
            if item is None:
                continue
            with self._lock:
                self._last_rx = self._clock()
            kind, data = item
            if kind == 'text':
                self._handle_text(data)
        return 'stopped'

    def _send_loop(self) -> None:
        p = self.params
        while True:
            with self._lock:
                while not self._stop.is_set() and not self._cmd.pending():
                    self._lock.wait(0.5)
                if self._stop.is_set():
                    return
                now = self._clock()
                conn = self._conn
                if conn is None or now - self._last_rx > p.stall_timeout_s:
                    self._cmd.clear()
                    self._cmd_dropped_no_link += 1
                    continue
                cmd = self._cmd.take(now)
                if cmd is None or self._closing:
                    continue
                self._cmd_sent += 1
            with self._send_lock:
                if self._closing:
                    continue
                try:
                    conn.send_text(encode(publish_op(self._cmd_topic, cmd)))
                except Exception as e:  # noqa: B902
                    self._fail(conn, f'send failed: {e or type(e).__name__}')

    # --- helpers ------------------------------------------------------------------------
    def _fail(self, conn: Any, reason: str) -> None:
        with self._lock:
            if self._conn is not conn or self._fail_reason:
                return
            self._fail_reason = reason
        conn.abort()

    def _handle_text(self, text: str) -> None:
        op = parse_incoming(text)
        if op is None:
            self._log_throttled('bad-json', 'rosbridge sent a frame that is not JSON')
            return
        kind = op['op']
        if kind == 'publish':
            entry = self._by_ros1.get(op.get('topic'))
            msg = op.get('msg')
            if entry is None or not isinstance(msg, dict):
                return
            with self._lock:
                self._last_msg[entry.ros1_topic] = self._clock()
            try:
                self._on_message(entry, msg)
            except Exception as e:  # noqa: B902 - one bad message must not kill the link
                self._log_throttled(f'conv:{entry.ros1_topic}',
                                    f'cannot republish {entry.ros1_topic} as '
                                    f'{entry.ros2_type}: {type(e).__name__}: {e}')
        elif kind == 'status':
            level = op.get('level', 'info')
            if level in ('error', 'warning'):
                self._log_throttled(f'status:{op.get("msg")}',
                                    f'rosbridge {level}: {op.get("msg")}')

    def _note_error(self, text: str) -> None:
        with self._lock:
            self._last_error = text
        self._log_throttled(f'err:{text}', text)

    def _log_throttled(self, key: str, text: str, period_s: float = 30.0) -> None:
        now = self._clock()
        with self._lock:
            last = self._log_times.get(key)
            if last is not None and now - last < period_s:
                return
            self._log_times[key] = now
        self._log.warning(text)

    def _notify(self, connected: bool) -> None:
        cb = self.on_state_change
        if cb is not None:
            try:
                cb(connected)
            except Exception:  # noqa: B902
                pass
