import { Component } from '@angular/core';
import { GoogleButton } from './google-button';
import { Brand } from '../brand';

@Component({
  selector: 'app-login',
  imports: [GoogleButton, Brand],
  templateUrl: './login-page.html',
  styleUrl: './login-page.scss',
})
export class LoginPage {}
