# Pointage automatique des professeurs

## 1. Supabase
Créer un projet, puis Connect > **Session pooler** : copier l'adresse (avec votre mot de passe). Les tables se créent toutes seules.

## 2. Render
New > Web Service > ce dépôt. Build : `npm install`. Start : `npm start`.
Variables d'environnement (jamais sur GitHub) :

| Nom | Valeur |
|---|---|
| DATABASE_URL | adresse Supabase |
| SECRET | longue suite aléatoire |
| ADMIN_TEL | téléphone du directeur, ex. +221770000000 |
| ADMIN_PIN | 6 chiffres |
| SCHOOL_LAT / SCHOOL_LNG | position de l'école (Google Maps) |
| RADIUS_M | 150 |
| TZ_ECOLE | Africa/Dakar (à adapter) |
| CRON_SECRET | autre suite aléatoire |
| TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM | pour les SMS (facultatif, payant) |

## 3. Envoi de fin de mois
Sur cron-job.org (ou un Cron Job Render, payant), le 1er de chaque mois à 00:05 :
requête POST vers `https://VOTRE-APP.onrender.com/cron/cloture` avec l'en-tête `x-cron-secret`.

WhatsApp via Twilio exige un modèle de message approuvé : commencez par le SMS.
La position GPS peut être falsifiée : le surveillant doit continuer à vérifier.
