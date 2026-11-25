# bot_whatsapp

Bot de WhatsApp modular em Node.js (ES Modules) usando [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys), [wa-sticker-formatter](https://github.com/AlenVelocity/wa-sticker-formatter) e [pino](https://github.com/pinojs/pino).

## Funcionalidades

- **Conexão por código de pareamento** (8 dígitos exibido no terminal)
- **Sessão local salva** em `./auth_info` (não commitar este diretório)
- **Reconexão automática** em quedas de rede
- **Carregamento dinâmico** de comandos da pasta `./commands/`
- **Comando `!fig` / `!figurinha` / `!s` / `!sticker`**: converte imagem, GIF ou vídeo curto (até 10s) em figurinha WebP
- **Suporte a mídia direta** (com legenda `!fig`) e **mídia citada** (resposta com `!fig`)
- **Funciona em privados, grupos e subgrupos de comunidades**
- **Suporte a menção do bot** antes do comando: `@numero !fig`
- **Suporte a álbuns** (múltiplas fotos/vídeos enviados de uma vez)
- **Mensagem amigável de erro** sem derrubar o processo

## Requisitos

- Node.js >= 20
- [FFmpeg](https://ffmpeg.org/) instalado no sistema (para figurinhas animadas de GIF/vídeo)

## Instalação

```bash
git clone https://github.com/SEU_USUARIO/bot_whatsapp.git
cd bot_whatsapp
npm install
```

## Uso

```bash
node index.js
```

Informe o número de telefone no formato `DDI + DDD + número` (ex: `5541999999999`).  
Um código de 8 dígitos será exibido no terminal. Insira esse código no WhatsApp do celular em **Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone**.

## Estrutura

```
index.js          # Conexão, pareamento, roteamento, cache de álbuns
commands/fig.js   # Comando de figurinha
auth_info/        # Sessão salva localmente (gerado automaticamente)
```

## Licença

ISC
