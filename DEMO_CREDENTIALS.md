# بيانات الديمو – PayLink

## الروابط

| الصفحة | الرابط |
|---|---|
| الويب أب | http://localhost:3000/app |
| Swagger | http://localhost:3000/api/v1/docs |

## الحسابات

الباسورد لكل الحسابات: **`DemoPass12345`**

| الدور | الموبايل |
|---|---|
| عميل (Customer) | `01012340001` |
| وكيل (Agent) | `01012340002` |
| أدمن (Admin) | `01012340003` |
| خدمة عملاء (Support) | `01012340004` |

## بيانات الكارت (Top up)

| الحقل | القيمة |
|---|---|
| Card token | `tok_demo` (أي قيمة تنفع، الكارت simulated) |
| المبلغ | `1000.00` |

## بيانات الفواتير

| الشركة | الحقل | القيمة | النتيجة |
|---|---|---|---|
| ElectroCo (كهربا) | رقم العداد | `12345` | فاتورة 350.00 |
| ElectroCo | رقم العداد | `67890` | فاتورة 1200.50 |
| ElectroCo | رقم العداد | `11111` | فاتورة 75.25 |
| AquaCo (مية) | رقم الحساب | `123456` | فاتورة 120.00 (بطيئة 2–4 ثواني) |
| AquaCo | رقم الحساب | `234567` | فاتورة 89.90 |
| AquaCo | رقم الحساب | `999999` | حساب مقفول (خطأ `E101`) |
| TopUpNet (شحن) | رقم الموبايل | `01012345678` | ينجح بعد ~3 ثواني |
| TopUpNet | رقم الموبايل | `01012340000` | يفشل والفلوس ترجع |

## عملاء إضافيين (للـ Support)

| الاسم | الموبايل | User ID (للـ Block) |
|---|---|---|
| Ahmed Hassan | `01098765432` | `b2b2a3b7-67a5-4e58-8c87-586313721251` |
| Mona Ali | `01234567890` | `1d06684c-89f0-447f-974e-73ca885628ae` |
| PayLink Demo Customer | `01012340001` | `f6e00058-a564-4871-97e3-d6d1c8da7b26` |

## المشهد 7 – Support (01012340004)

| الخطوة | استعمل |
|---|---|
| Find payment (عملية فشلت ورجعت فلوسها، تاريخها كامل) | `PL-MXUBNW0Z-0E52C5C4` |
| Find payment (عملية ناجحة) | 

`PL-MXUBNKQD-BB372DCC` |
| Refund (فاتورة مية بتاعة أحمد، COMPLETED) | `PL-MXUBNNNG-5C84350C` |
| بحث بالحالة | `REFUNDED` أو `COMPLETED` |
| بحث بالشركة | `TOPUPNET` / `AQUACO` / `ELECTROCO` |
| Block ثم Unblock | User ID بتاع Ahmed (فوق)، السبب: `Suspicious activity` |

ملحوظة: الـ refund بيشتغل على العمليات اللي حالتها **COMPLETED** بس، ومرة واحدة لكل عملية.

## المشهد 9 – Admin (01012340003)

| الخطوة | القيمة الحالية | جرّب تغيّرها لـ |
|---|---|---|
| Billers | ElectroCo / AquaCo / TopUpNet مفتوحين | اقفل AquaCo وبعدين افتحها تاني |
| Fee rules – ELECTRICITY | ثابت `2.50` | `3.00` |
| Fee rules – MOBILE | `1.5%` وأقل حاجة `1.00` | سيبها |
| Business settings – AGENT_COMMISSION_RATE | `0.40` | `0.50` |
| Business settings – DAILY_LIMIT_BASIC | `5000.00` | سيبها |
| Daily totals | فيها كل عمليات النهارده | — |

## أوامر الترمينال

```bash
# حالة الكونتينرز (المشهد 1)
docker compose ps

# وقّع شركة المية (المشهد 6)
curl -X POST localhost:4002/__admin/mode -d '{"mode":"down"}'

# رجّعها تشتغل
curl -X POST localhost:4002/__admin/mode -d '{"mode":"normal"}'
```
