import { useEffect, useRef, useState } from "react";
import { edgeFunctionBaseUrl, publicAnonKey, realtimeTable, supabase } from "./supabase";
import "./App.css";
import notificationSoundUrl from "./assets/Voicy_Anime Sound.mp3";

function App() {
  const [introDone, setIntroDone] = useState(false);
  const [messages, setMessages] = useState([]);
  const [name, setName] = useState("");
  const [goodText, setGoodText] = useState("");
  const [badText, setBadText] = useState("");
  const [isFetching, setIsFetching] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const broadcastChannelRef = useRef(null);
  const audioRef = useRef(null);
  const audioUnlockedRef = useRef(false);
  const lastNotifiedIdRef = useRef("");

  const normalizeMessages = (raw) => {
    const arr = Array.isArray(raw) ? raw : [];
    return arr
      .map((item) => {
        const m = item && typeof item === "object" ? item : {};
        const v = m.value && typeof m.value === "object" ? m.value : null;
        const base = v || m;

        return {
          id: base.id || m.key || crypto.randomUUID(),
          name: base.name || base.nick || base.nickname || "",
          good: base.good || "",
          bad: base.bad || "",
          createdAt: base.createdAt || base.created_at || "",
        };
      })
      .filter((m) => m.good || m.bad)
      .sort((a, b) => {
        const ta = a.createdAt ? Date.parse(a.createdAt) : Number.NEGATIVE_INFINITY;
        const tb = b.createdAt ? Date.parse(b.createdAt) : Number.NEGATIVE_INFINITY;
        return (Number.isFinite(tb) ? tb : Number.NEGATIVE_INFINITY) -
          (Number.isFinite(ta) ? ta : Number.NEGATIVE_INFINITY);
      });
  };

  const fetchMessages = async () => {
    setError("");
    setIsFetching(true);
    try {
      const response = await fetch(`${edgeFunctionBaseUrl}/messages`, {
        headers: {
          Authorization: `Bearer ${publicAnonKey}`,
        },
      });

      if (!response.ok) {
        throw new Error("Failed to fetch messages");
      }

      const data = await response.json();
      const next = normalizeMessages(data?.messages);
      setMessages(next);
    } catch (e) {
      setError("Mesajlar yüklenirken bir hata oluştu.");
    } finally {
      setIsFetching(false);
    }
  };

  const ensureAudioUnlocked = async () => {
    if (audioUnlockedRef.current) return;
    if (!audioRef.current) return;
    try {
      audioRef.current.muted = true;
      await audioRef.current.play();
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.muted = false;
      audioUnlockedRef.current = true;
    } catch {
      audioUnlockedRef.current = false;
    }
  };

  const playNotification = async (id) => {
    if (!id || id === lastNotifiedIdRef.current) return;
    if (!audioUnlockedRef.current) return;
    if (!audioRef.current) return;

    lastNotifiedIdRef.current = id;

    try {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      await audioRef.current.play();
    } catch {
      // ignore autoplay / user gesture restrictions
    }
  };

  useEffect(() => {
    if (!introDone) return;
    fetchMessages();
  }, [introDone]);

  useEffect(() => {
    const audio = new Audio(notificationSoundUrl);
    audio.preload = "auto";
    audio.volume = 0.6;
    audioRef.current = audio;

    return () => {
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onFirstGesture = () => {
      ensureAudioUnlocked();
    };
    window.addEventListener("pointerdown", onFirstGesture, { once: true });
    return () => {
      window.removeEventListener("pointerdown", onFirstGesture);
    };
  }, []);

  useEffect(() => {
    if (!introDone) return;
    const channel = supabase
      .channel("messages-realtime")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: realtimeTable },
        (payload) => {
          const normalized = normalizeMessages([payload?.new]);
          if (!normalized.length) {
            fetchMessages();
            return;
          }

          const next = normalized[0];
          setMessages((prev) => {
            if (prev.some((m) => m.id === next.id)) return prev;
            return [next, ...prev];
          });

          playNotification(next.id);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [introDone]);

  useEffect(() => {
    if (!introDone) return;
    const channel = supabase.channel("kv_store:all", {
      config: { broadcast: { self: true, ack: true } },
      private: true,
    });

    broadcastChannelRef.current = channel;

    channel.on("broadcast", { event: "messages_updated" }, () => {
      fetchMessages();
    });

    channel.subscribe();

    return () => {
      broadcastChannelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, [introDone]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const good = goodText.trim();
    const bad = badText.trim();
    const nickname = name.trim();
    if (!good || !bad) {
      setError("Lütfen her iki alanı da doldurun.");
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch(`${edgeFunctionBaseUrl}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${publicAnonKey}`,
        },
        body: JSON.stringify({
          good,
          bad,
          name: nickname,
          nick: nickname,
          nickname,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to submit message");
      }

      const data = await response.json();
      if (data?.message) {
        const normalized = normalizeMessages([data.message]);
        if (normalized.length) {
          setMessages((prev) => [normalized[0], ...prev]);
        } else {
          await fetchMessages();
        }
      } else {
        await fetchMessages();
      }

      await broadcastChannelRef.current?.send({
        type: "broadcast",
        event: "messages_updated",
        payload: { at: Date.now() },
      });

      setGoodText("");
      setBadText("");
      setName("");
      setIsModalOpen(false);
    } catch (e) {
      setError("Mesaj gönderilirken bir hata oluştu.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setError("");
  };

  return (
    <div className="page">
      {!introDone ? (
        <div className="introOverlay" onAnimationEnd={() => setIntroDone(true)}>
          <div className="introCard">
            <div className="introBadge">🎂</div>
            <h1 className="introTitle">İyi ki doğdun Faruk</h1>
            <p className="introSubtitle">Roast duvarı hazırlanıyor...</p>
            <div className="introConfetti" aria-hidden="true" />
          </div>
        </div>
      ) : null}

      <header className="header">
        <h1>Standart Faruk’a Roast Duvarı</h1>
        <p className="subtitle">Komedyen doğdu. Sende 1 iyi, 1 kötü yaz. Mikrofona yaklaş.</p>
      </header>

      {introDone ? (
        <>
          <section className="panel">
            <div className="actions">
              <button type="button" onClick={() => setIsModalOpen(true)}>
                Sahneye Çık
              </button>
              <button type="button" className="secondary" onClick={fetchMessages} disabled={isFetching}>
                {isFetching ? "Yükleniyor..." : "Yenile"}
              </button>
            </div>
          </section>

          {isModalOpen ? (
            <div className="modalBackdrop" onMouseDown={closeModal}>
              <div
                className="modal"
                role="dialog"
                aria-modal="true"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="modalHeader">
                  <h2>Standart Faruk’a Mesaj</h2>
                  <button type="button" className="iconButton" onClick={closeModal} aria-label="Kapat">
                    ✕
                  </button>
                </div>

                <form className="form" onSubmit={onSubmit}>
                  <div className="field">
                    <label htmlFor="name">Nick / İsim (opsiyonel)</label>
                    <input
                      id="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Korkma, takma isim de olur"
                      autoComplete="nickname"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="good">İyi yönü</label>
                    <textarea
                      id="good"
                      value={goodText}
                      onChange={(e) => setGoodText(e.target.value)}
                      placeholder="Mesela: Sahne enerjisi ayrı güzel..."
                      rows={4}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="bad">Kötü yönü</label>
                    <textarea
                      id="bad"
                      value={badText}
                      onChange={(e) => setBadText(e.target.value)}
                      placeholder="Mesela: Punchline’ı uzatıyor ama seviyoruz..."
                      rows={4}
                    />
                  </div>
                  <div className="actions">
                    <button type="submit" disabled={isSubmitting}>
                      {isSubmitting ? "Alkış Bekleniyor..." : "Mikrofona Konuş"}
                    </button>
                    <button type="button" className="secondary" onClick={closeModal} disabled={isSubmitting}>
                      Sahneyi Terk Et
                    </button>
                  </div>
                  {error ? <div className="error">{error}</div> : null}
                </form>
              </div>
            </div>
          ) : null}

          <section className="panel">
            <div className="listHeader">
              <h2>Mesajlar ({messages.length})</h2>
            </div>

            {isFetching ? (
              <ul className="list skeletonList" aria-label="Mesajlar yükleniyor">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <li key={idx} className="item skeletonItem">
                    <div className="itemTop">
                      <div className="skeletonLine skName" />
                      <div className="skeletonLine skDate" />
                    </div>
                    <div className="message">
                      <div className="skeletonLine skText" />
                      <div className="skeletonLine skText" />
                    </div>
                  </li>
                ))}
              </ul>
            ) : messages.length === 0 ? (
              <div className="empty">Henüz mesaj yok. İlk mesajı sen gönder.</div>
            ) : (
              <ul className="list">
                {messages.map((m) => (
                  <li key={m.id} className="item">
                    <div className="itemTop">
                      <div className="name">{m.name || "Anonim"}</div>
                      <div className="date">
                        {m.createdAt ? new Date(m.createdAt).toLocaleString() : ""}
                      </div>
                    </div>
                    <div className="message">
                      <div>
                        <strong>İyi:</strong> {m.good}
                      </div>
                      <div>
                        <strong>Kötü:</strong> {m.bad}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

export default App;
