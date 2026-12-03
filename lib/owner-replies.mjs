/**
 * Mensagens iniciais dos atalhos "/" da conta titular (textos fornecidos pela Aline: PIX, nome, endereço e preços).
 * Ficam só no servidor: não vão para o código público do navegador e só são entregues à conta titular (papel 'admin'),
 * na base real. Salões convidados ('member') e a demonstração começam sem atalhos.
 * Referências: public/quick-replies.js e lib/state-handler.mjs.
 */
const OWNER_REPLIES = Object.freeze([
    { id: 'qr-avaliacao', key: 'avaliacao', title: 'Avaliação capilar online', text: `Avaliação Capilar Online ✨
Para sua segurança e um resultado impecável, responda essas perguntinhas:


1️⃣ Cor e Tom: Você possui alguma coloração ou tonalizante? Se sim, qual cor e quando foi a última aplicação?

2️⃣ Químicas de Alisamento: Já fez progressiva, selagem ou botox? Sabe me dizer se a base era formol ou ácida? (Aproximadamente quanto tempo faz a última vez?)

3️⃣ Descoloração: Possui mechas ou algum tipo de descoloração nos fios?

4️⃣ Volume: Você considera que tem pouco, muito ou uma quantidade normal de cabelo?

5️⃣ Foto Real: Por favor, me envie uma foto atual do seu cabelo (de costas e na luz natural, se possível) para eu analisar o comprimento e densidade. 📸` },
    { id: 'qr-sinal', key: 'sinal', title: 'Sinal e PIX', text: `Perfeito! Já pré -reservei esse horário aqui para você. 🖤
Para garantir a sua vaga na agenda, trabalhamos com um sinal de R$ 70,00, que depois é descontado do valor total do seu procedimento no dia.

🔑 Chave PIX: 41995683624

👤 Nome: Aline Schmidt de Camargo

_Apenas um detalhe: se precisar cancelar ou remarcar, nos avise com pelo menos 48h de antecedência para não perder o sinal, combinado?_

Assim que fizer o PIX, me manda o comprovante aqui! ✂️✨` },
    { id: 'qr-agendado', key: 'agendado', title: 'Agendamento confirmado', text: `Uhul! Tudo certo e agendado! ✂️🌈

Anota aí para não esquecer:

🗓️ Data:
⏰ Horário:
📍 Local: Youfree — Alameda Cabral, 423 - Centro

🚗 *Estacionamento Conveniado:*

Temos parceria com o estacionamento na Alameda Cabral, 349.

* *Valor:* R$ 15,00 por até 3 horas.

* *Período:* R$ 18,00.

* ⚠️ Importante: Lembre-se de pedir o carimbo na nossa recepção para garantir esse valor especial!

Dica das Gurias: Venha com o cabelo lavado de no máximo 48h e seco. Ah, traga também uma blusa ou camiseta reserva! Acidentes acontecem e assim garantimos que você saia com o look impecável. Mal podemos esperar para te atender! Até lá! 🖤

(Caso precise desmarcar ou atrasar, nos avise com pelo menos 48h de antecedência, por favor!)` },
    { id: 'qr-valores', key: 'valores', title: 'Valores de corte', text: `💇🏻‍♀️ Seguem os valores de corte:

* *Corte Manutenção (Pontas):* R$ 130,00

* *Corte Mudança (Design/Camadas):* R$ 160,00

* *Corte Cacheado (Especializado):* R$ 180,00
_(Incluso lavagem e finalização nas três opções! )_

💆🏻‍♀️*Combos de Corte + Tratamento:*

* *Combo Red Iron + Ozonioterapia:* R$ 350,00
_(Inclui: Corte + Shampoo de tratamento + Nutrição ou Hidratação + Acidificação Red Iron + Ozonioterapia)_

* *Combo Ritual Kérastase:* R$ 395,00
_(Inclui: Corte + Tratamento de Luxo Kérastase personalizado)_

💵 *Pagamento:* Valores válidos para Pix ou dinheiro. No cartão de crédito, há o acréscimo da taxa da maquininha.

Qual das opções você prefere agendar?` },
    { id: 'qr-boasvindas', key: 'boasvindas', title: 'Boas-vindas (estamos atendendo)', text: `Olá! Que bom ter você por aqui! 🖤

Aqui é a Hanne e a Aline! Somos cabeleireiras alternativas. No momento estamos atendendo, mas já queremos adiantar o seu contato.


Por favor, nos envie:

* *Seu nome:*

* *Serviço desejado:*

* *Foto de inspiração do seu objetivo*

Assim que liberarmos as mãos, já te respondemos! ✨✂️` }
]);

/** Lista inicial de atalhos da conta: os textos da Aline só para a titular, na base real (cópia, para ninguém alterar a original). */
export function quickReplyDefaults(account, isExample) {
    return account?.role === 'admin' && !account.disabled && !isExample ? structuredClone([...OWNER_REPLIES]) : [];
}
