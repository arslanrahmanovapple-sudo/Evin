# Evin - sunucu koruma güncellemesi

Bu paket mevcut `server.js` dosyasının koruma eklenmiş sürümünü içerir.

## Uygulama
1. GitHub deposundaki mevcut `server.js` dosyasını yedekleyin.
2. Bu paketteki `server.js` dosyasını deponun kök dizinindeki dosyayla değiştirin.
3. Değişikliği GitHub'a commit edin.
4. Render otomatik deploy ayarlıysa yeni sürüm otomatik yayınlanır; değilse Render Dashboard'dan Manual Deploy başlatın.
5. Render Logs bölümünde `EVIN hazır` mesajını ve hata olup olmadığını kontrol edin.

`package.json` değişikliği gerekmiyor. Yeni ücretli servis veya paket yok.

## Eklenenler
- HTTP ana sayfa isteği: IP başına 120 istek/dakika.
- WebSocket bağlantı denemesi: IP başına 30/dakika.
- Aynı IP'den en fazla 8 açık WebSocket bağlantısı.
- Oda başına en fazla 2 kişi.
- Genel mesaj ve konu bazlı hız sınırları.
- Mesaj boyutu sınırı ve temel payload doğrulaması.
- WebRTC sinyallerini yalnızca hedef eşe iletme.
- Kapanan bağlantılarda oda ve IP sayaçlarını temizleme.
- İstemcinin beklediği `me` peer kimliğini düzeltme ve mesajı gönderene geri yansıtmama.

## Önemli sınırlar
- Sayaçlar bellekte tutulur; Render servisi yeniden başlarsa sıfırlanır.
- Birden fazla sunucu instance'ı kullanılırsa ortak Redis gibi bir sayaç deposu gerekir.
- Bu uygulama seviyesi koruma, büyük ölçekli ağ/DDoS saldırılarına karşı tek başına yeterli değildir.
- Güncellemeden sonra oda oluşturma, iki cihazla katılma, sohbet, film bağlantısı ve WebRTC ses/video akışını test edin.
